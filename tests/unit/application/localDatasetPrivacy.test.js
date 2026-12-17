import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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

const { fetch: fetchLocal } = await import('#app/infrastructure/breach/sources/localDataset.js');
const { evaluateExposure } = await import('#app/application/breachExposure.js');
const { recordExposure } = await import('#app/application/recordExposure.js');
const { revealEvidence } = await import('#app/infrastructure/breach/breachFindingStore.js');
const { createBreachRoutes } = await import('#app/interface/http/breachRoutes.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');

const RAW_PASSWORD = 'SuperSecretLocalDumpPassword!';
let tmpDir;

beforeEach(async () => {
    dbState.findings = [];
    dbState.incidents = [];
    dbState.seq = 1;
    Object.values(logs).forEach(fn => fn.mockReset());
    invalidateSettings();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atalaia-local-privacy-'));
    await fs.writeFile(path.join(tmpDir, 'dump.txt'), `alice@acme.com:${RAW_PASSWORD}\n`);
    process.env.BREACH_LOCAL_DATASET_DIR = tmpDir;
});

afterEach(async () => {
    delete process.env.BREACH_LOCAL_DATASET_DIR;
    invalidateSettings();
    if (tmpDir) {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

describe('localDataset end-to-end privacy boundary', () => {
    test('encrypts rawEvidence at rest and never exposes plaintext password in findings, incidents, or logs', async () => {
        const assets = [{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }];
        const items = await fetchLocal(assets);
        const proto = evaluateExposure(assets, items, { sourceName: 'localdataset', sourceTier: 'standard' });
        await recordExposure(proto);

        expect(dbState.findings).toHaveLength(1);
        expect(dbState.findings[0].evidence_cipher).toBeTruthy();
        expect(dbState.findings[0].evidence_cipher).not.toContain(RAW_PASSWORD);
        expect(await revealEvidence(dbState.findings[0].id)).toBe(`alice@acme.com:${RAW_PASSWORD}`);

        const app = express();
        app.use(express.json());
        app.use('/api/v1/breach-monitor', createBreachRoutes());

        const findingsRes = await request(app).get('/api/v1/breach-monitor/findings');
        expect(findingsRes.status).toBe(200);
        const findingsJson = JSON.stringify(findingsRes.body);
        expect(findingsJson).not.toContain(RAW_PASSWORD);
        expect(findingsRes.body.findings[0].evidenceHint).toBe('alice@acme.com:Su••••');
        expect(findingsRes.body.findings[0].severity).toBe('CRITICAL');

        const incidentsRes = await request(app).get('/api/v1/breach-monitor/incidents');
        expect(incidentsRes.status).toBe(200);
        const incidentsJson = JSON.stringify(incidentsRes.body);
        expect(incidentsJson).not.toContain(RAW_PASSWORD);
        expect(incidentsRes.body.incidents[0].evidence.evidenceHint).toBe('alice@acme.com:Su••••');

        const allLogs = JSON.stringify(Object.values(logs).map(fn => fn.mock.calls));
        expect(allLogs).not.toContain(RAW_PASSWORD);
    });
});
