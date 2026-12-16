/**
 * Recording dork findings: every genuinely new exposure is queued for the
 * assess-and-notify job, announced only at/above the threshold; a re-sighting
 * queues nothing. If the queue is down, an at/above-threshold finding still
 * alerts directly (and the alert carries no plaintext snippet).
 */
import { jest } from '@jest/globals';

const postMock = jest.fn().mockResolvedValue({ status: 200, data: {} });
jest.unstable_mockModule('axios', () => ({ default: { post: postMock, get: jest.fn() } }));
const enqueueAssessment = jest.fn(async () => ({ accepted: true, jobId: 'j' }));
jest.unstable_mockModule('#app/application/assessAndNotify.js', () => ({ enqueueAssessment }));

const { test, expect, beforeAll, afterAll, beforeEach } = await import('@jest/globals');
const {
    describeWithDatabase: describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
    truncateAll,
} = await import('../../helpers/postgres.js');

const { schema } = useSchema('record_dork_findings');
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const { query } = await import('#app/infrastructure/db/pool.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const { recordDorkFindings } = await import('#app/application/recordDorkFindings.js');

async function seed() {
    const a = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN','ex.com') RETURNING id`);
    const t = await query(`INSERT INTO dork_templates (source, external_id, category, dork) VALUES ('t','e','FILES_PASSWORDS','d') RETURNING id`);
    return { assetId: a.rows[0].id, templateId: t.rows[0].id };
}

function proto(ids, over = {}) {
    return {
        assetId: ids.assetId,
        assetValue: 'ex.com',
        templateId: ids.templateId,
        category: 'FILES_PASSWORDS',
        provider: 'serpapi',
        url: 'https://ex.com/.env',
        title: 'env',
        snippet: 'DB_PASSWORD=hunter2',
        verdict: 'match',
        severity: 'CRITICAL',
        ...over,
    };
}

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
});
afterAll(async () => {
    if (!hasDatabase) return;
    await tearDownSchema(schema);
});
beforeEach(async () => {
    if (!hasDatabase) return;
    await truncateAll();
    postMock.mockClear();
    enqueueAssessment.mockClear();
    enqueueAssessment.mockResolvedValue({ accepted: true, jobId: 'j' });
    process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.test/abc';
    delete process.env.RECON_NOTIFY_MIN_SEVERITY;
    invalidateSettings();
});

describe('recordDorkFindings', () => {
    test('a new critical finding is queued to be assessed and announced, not sent inline', async () => {
        const ids = await seed();
        const result = await recordDorkFindings([proto(ids)]);
        expect(result.inserted).toBe(1);
        expect(result.notified).toBe(1);
        expect(enqueueAssessment).toHaveBeenCalledTimes(1);
        expect(enqueueAssessment.mock.calls[0][0]).toMatchObject({ kind: 'recon', notify: true });
        expect(postMock).not.toHaveBeenCalled();
    });

    test('a re-sighting queues nothing', async () => {
        const ids = await seed();
        await recordDorkFindings([proto(ids)]);
        enqueueAssessment.mockClear();
        const result = await recordDorkFindings([proto(ids)]);
        expect(result.inserted).toBe(0);
        expect(result.notified).toBe(0);
        expect(enqueueAssessment).not.toHaveBeenCalled();
    });

    test('a finding below the threshold is assessed but not announced', async () => {
        const ids = await seed();
        const result = await recordDorkFindings([
            proto(ids, { url: 'https://ex.com/login', category: 'WEB_SERVER_DETECTION', severity: 'LOW' }),
        ]);
        expect(result.inserted).toBe(1);
        expect(result.notified).toBe(0);
        expect(enqueueAssessment.mock.calls[0][0]).toMatchObject({ kind: 'recon', notify: false });
        expect(postMock).not.toHaveBeenCalled();
    });

    test('with the queue down, an above-threshold finding alerts directly, with no plaintext', async () => {
        enqueueAssessment.mockRejectedValue(new Error('queue down'));
        const ids = await seed();
        const result = await recordDorkFindings([
            proto(ids),
            proto(ids, { url: 'https://ex.com/login', category: 'WEB_SERVER_DETECTION', severity: 'LOW' }),
        ]);
        expect(result.inserted).toBe(2);
        expect(postMock).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(postMock.mock.calls[0][1])).not.toContain('hunter2');
    });
});
