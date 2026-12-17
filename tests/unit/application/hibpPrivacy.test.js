import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import request from 'supertest';

process.env.TOKEN_ENCRYPTION_KEY = 'test-privacy-encryption-key';
process.env.BREACH_MONITOR_ENABLED = 'true';

const logs = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.unstable_mockModule('#app/infrastructure/logger.js', () => ({ default: logs }));

const dbState = { findings: [], incidents: [], sourceConfig: new Map(), seq: 1 };
jest.unstable_mockModule('#app/infrastructure/db/pool.js', () => ({
    withTransaction: jest.fn(async fn => fn(null)),
    connectionString: jest.fn(() => 'postgres://test'),
    getPool: jest.fn(),
    closePool: jest.fn(),
    query: jest.fn(async (sql, params) => {
        if (sql.includes('INSERT INTO breach_source_config')) {
            dbState.sourceConfig.set(params.name, {
                name: params.name,
                api_key_cipher: params.cipher,
                api_key_hint: params.hint,
                base_url: params.baseUrl,
                updated_at: new Date().toISOString(),
                updated_by: params.changedBy,
            });
        }
        return { rows: [], rowCount: 1 };
    }),
    queryAll: jest.fn(async sql => {
        if (sql.includes('FROM breach_findings')) return [...dbState.findings];
        if (sql.includes('FROM breach_incidents')) return [...dbState.incidents];
        return [];
    }),
    queryOne: jest.fn(async (sql, params) => {
        if (sql.includes('FROM breach_source_config')) {
            return dbState.sourceConfig.get(params.name) ?? null;
        }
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

const { fetch: fetchHibp } = await import('#app/infrastructure/breach/sources/hibp.js');
const { evaluateExposure } = await import('#app/application/breachExposure.js');
const { recordExposure } = await import('#app/application/recordExposure.js');
const { createBreachRoutes } = await import('#app/interface/http/breachRoutes.js');

const SECRET_KEY = 'hibp-super-secret-api-key-12345';
const originalFetch = globalThis.fetch;

beforeEach(() => {
    dbState.findings = [];
    dbState.incidents = [];
    dbState.sourceConfig = new Map();
    dbState.seq = 1;
    delete process.env.HIBP_API_KEY;
    process.env.HIBP_RATE_LIMIT_MS = '0';
    Object.values(logs).forEach(fn => fn.mockReset());
    globalThis.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => [{ Name: 'Adobe', BreachDate: '2013-10-04' }],
    });
});

afterEach(() => {
    delete process.env.HIBP_API_KEY;
    delete process.env.HIBP_RATE_LIMIT_MS;
    globalThis.fetch = originalFetch;
});

describe('hibp end-to-end privacy boundary', () => {
    test('encrypts API key at rest and never exposes it in sources, findings, incidents, or logs', async () => {
        const app = express();
        app.use(express.json());
        app.use('/api/v1/breach-monitor', createBreachRoutes());

        const putRes = await request(app)
            .put('/api/v1/breach-monitor/sources/hibp/config')
            .send({ apiKey: SECRET_KEY });
        expect(putRes.status).toBe(200);
        expect(putRes.body.hasKey).toBe(true);
        expect(JSON.stringify(putRes.body)).not.toContain(SECRET_KEY);
        expect(dbState.sourceConfig.get('hibp').api_key_cipher).not.toContain(SECRET_KEY);

        const sourcesRes = await request(app).get('/api/v1/breach-monitor/sources');
        expect(sourcesRes.status).toBe(200);
        expect(JSON.stringify(sourcesRes.body)).not.toContain(SECRET_KEY);

        const assets = [{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }];
        const items = await fetchHibp(assets);
        const proto = evaluateExposure(assets, items, { sourceName: 'hibp', sourceTier: 'standard' });
        await recordExposure(proto);

        const findingsRes = await request(app).get('/api/v1/breach-monitor/findings');
        expect(findingsRes.status).toBe(200);
        expect(JSON.stringify(findingsRes.body)).not.toContain(SECRET_KEY);
        expect(findingsRes.body.findings[0].severity).toBe('MEDIUM');

        const incidentsRes = await request(app).get('/api/v1/breach-monitor/incidents');
        expect(incidentsRes.status).toBe(200);
        expect(JSON.stringify(incidentsRes.body)).not.toContain(SECRET_KEY);

        const allLogs = JSON.stringify(Object.values(logs).map(fn => fn.mock.calls));
        expect(allLogs).not.toContain(SECRET_KEY);
    });
});
