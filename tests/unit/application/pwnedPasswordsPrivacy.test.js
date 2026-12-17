import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import request from 'supertest';

process.env.TOKEN_ENCRYPTION_KEY = 'test-privacy-encryption-key';
process.env.BREACH_MONITOR_ENABLED = 'true';

const logs = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.unstable_mockModule('#app/infrastructure/logger.js', () => ({ default: logs }));

const dbState = { findings: [], incidents: [], seq: 1 };
jest.unstable_mockModule('#app/infrastructure/db/pool.js', () => ({
    withTransaction: jest.fn(async fn => fn(null)),
    connectionString: jest.fn(() => 'postgres://test'),
    getPool: jest.fn(),
    closePool: jest.fn(),
    query: jest.fn(async () => ({ rows: [], rowCount: 0 })),
    queryAll: jest.fn(async sql => {
        if (sql.includes('FROM breach_findings')) return [...dbState.findings];
        if (sql.includes('FROM breach_incidents')) return [...dbState.incidents];
        return [];
    }),
    queryOne: jest.fn(async (sql, params) => {
        if (sql.includes('INSERT INTO breach_findings')) {
            const row = {
                id: dbState.seq++,
                asset_id: params.assetId,
                asset_kind: params.assetKind,
                asset_value: params.assetValue,
                source_name: params.sourceName,
                source_ref: params.sourceRef,
                match_kind: params.matchKind,
                verdict: params.verdict,
                reason: params.reason,
                evidence_cipher: params.cipher,
                evidence_hint: params.evidenceHint,
                severity: params.severity,
                observed_at: params.observedAt,
                created_at: new Date().toISOString(),
            };
            dbState.findings.push(row);
            return row;
        }
        if (sql.includes('SELECT evidence_cipher FROM breach_findings')) {
            return dbState.findings.find(f => f.id === params.id) ?? null;
        }
        if (sql.includes('SELECT * FROM breach_incidents WHERE fingerprint')) {
            return dbState.incidents.find(i => i.fingerprint === params.fingerprint) ?? null;
        }
        if (sql.includes('INSERT INTO breach_incidents')) {
            const row = {
                id: dbState.seq++,
                fingerprint: params.fingerprint,
                title: params.title,
                severity: params.severity,
                status: 'OPEN',
                asset_id: params.assetId,
                source_name: params.sourceName,
                record_count: params.recordCount,
                evidence: typeof params.evidence === 'string' ? JSON.parse(params.evidence) : params.evidence,
                first_seen_at: new Date().toISOString(),
                last_seen_at: new Date().toISOString(),
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            dbState.incidents.push(row);
            return row;
        }
        return null;
    }),
}));

const { fetch: fetchPwned } = await import('#app/infrastructure/breach/sources/pwnedPasswords.js');
const { evaluateExposure } = await import('#app/application/breachExposure.js');
const { recordExposure } = await import('#app/application/recordExposure.js');
const { revealEvidence } = await import('#app/infrastructure/breach/breachFindingStore.js');
const { createBreachRoutes } = await import('#app/interface/http/breachRoutes.js');

const SHA1_HASH = '5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8';
const SHA1_SUFFIX = '1E4C9B93F3F0682250B6CF8331B7EE68FD8';
const RAW_PAIR = `${SHA1_HASH}:${SHA1_HASH}`;

const originalFetch = globalThis.fetch;

beforeEach(() => {
    dbState.findings = [];
    dbState.incidents = [];
    dbState.seq = 1;
    Object.values(logs).forEach(fn => fn.mockReset());
    globalThis.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        text: async () => `${SHA1_SUFFIX}:42\r\n`,
    });
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe('pwnedPasswords end-to-end privacy boundary', () => {
    test('encrypts rawEvidence at rest and exposes only masked evidenceHint in findings, incidents, and logs', async () => {
        const assets = [{ id: 1, kind: 'HASH', value: SHA1_HASH }];
        const items = await fetchPwned(assets);
        const proto = evaluateExposure(assets, items, { sourceName: 'pwnedpasswords', sourceTier: 'standard' });
        await recordExposure(proto);

        expect(dbState.findings).toHaveLength(1);
        expect(dbState.findings[0].evidence_cipher).toBeTruthy();
        expect(dbState.findings[0].evidence_cipher).not.toContain(RAW_PAIR);
        expect(await revealEvidence(dbState.findings[0].id)).toBe(RAW_PAIR);

        const app = express();
        app.use(express.json());
        app.use('/api/v1/breach-monitor', createBreachRoutes());

        const findingsRes = await request(app).get('/api/v1/breach-monitor/findings');
        expect(findingsRes.status).toBe(200);
        const findingsJson = JSON.stringify(findingsRes.body);
        expect(findingsJson).not.toContain(RAW_PAIR);
        expect(findingsRes.body.findings[0].evidenceHint).toContain('5b••••');
        expect(findingsRes.body.findings[0].verdict).toBe('match');
        expect(findingsRes.body.findings[0].severity).toBe('HIGH');
        expect(findingsRes.body.findings[0].reason).toContain('42');

        const incidentsRes = await request(app).get('/api/v1/breach-monitor/incidents');
        expect(incidentsRes.status).toBe(200);
        const incidentsJson = JSON.stringify(incidentsRes.body);
        expect(incidentsJson).not.toContain(RAW_PAIR);
        expect(incidentsRes.body.incidents[0].evidence.evidenceHint).toContain('5b••••');

        const allLogs = JSON.stringify(Object.values(logs).map(fn => fn.mock.calls));
        expect(allLogs.toLowerCase()).not.toContain(RAW_PAIR);
        expect(allLogs.toLowerCase()).not.toContain(SHA1_SUFFIX.toLowerCase());
    });
});
