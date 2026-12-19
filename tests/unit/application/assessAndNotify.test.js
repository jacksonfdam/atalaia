import { jest } from '@jest/globals';

/**
 * The assess-and-notify job: assessment first, then the alert, with a bounded
 * wait and a send-once guard. Stores, the model and the notifiers are mocked —
 * what is under test is the order of things and what each failure leads to.
 */

const calls = [];
const rows = { breach: new Map(), recon: new Map() };
const settings = new Map();

const store = kind => ({
    get: jest.fn(async id => rows[kind].get(id) ?? null),
    setAssessment: jest.fn(async (id, assessment) => {
        calls.push(`${kind}.setAssessment`);
        const row = rows[kind].get(id);
        if (row) row.assessment = assessment;
        return row ?? null;
    }),
    markNotified: jest.fn(async id => {
        calls.push(`${kind}.markNotified`);
        const row = rows[kind].get(id);
        if (row) row.notifiedAt = new Date().toISOString();
    }),
});
const breachStore = store('breach');
const reconStore = store('recon');

const answer = async () => {
    calls.push('generate');
    return { summary: 's', risk: 'HIGH', reasoning: 'r', nextSteps: [], model: 'm', generatedAt: 'now' };
};
const generateAssessment = jest.fn(answer);
const notifyBreachIncident = jest.fn(async () => calls.push('notifyBreach'));
const notifyReconFinding = jest.fn(async () => calls.push('notifyRecon'));
const getAsset = jest.fn(async () => ({ id: 1, kind: 'EMAIL', value: 'a@acme.com' }));
const enqueue = jest.fn(async () => ({ accepted: true, jobId: 'j' }));

jest.unstable_mockModule('../../../src/infrastructure/breach/incidentStore.js', () => ({
    getIncident: breachStore.get,
    setAssessment: breachStore.setAssessment,
    markNotified: breachStore.markNotified,
}));
jest.unstable_mockModule('../../../src/infrastructure/recon/dorkFindingStore.js', () => ({
    getFinding: reconStore.get,
    setAssessment: reconStore.setAssessment,
    markNotified: reconStore.markNotified,
}));
jest.unstable_mockModule('../../../src/infrastructure/breach/monitoredAssetStore.js', () => ({ getAsset }));
jest.unstable_mockModule('../../../src/application/assessFinding.js', () => ({ generateAssessment }));
jest.unstable_mockModule('../../../src/infrastructure/notifiers/breachNotify.js', () => ({ notifyBreachIncident }));
jest.unstable_mockModule('../../../src/infrastructure/notifiers/reconNotify.js', () => ({ notifyReconFinding }));
jest.unstable_mockModule('../../../src/infrastructure/settings.js', () => ({
    getSetting: jest.fn(async key => settings.get(key)),
}));
jest.unstable_mockModule('../../../src/infrastructure/queue/boss.js', () => ({ enqueue }));

const { assessAndNotify, enqueueAssessment } = await import('../../../src/application/assessAndNotify.js');

const NOW = 1_000_000_000_000;
const now = () => NOW;

beforeEach(() => {
    calls.length = 0;
    rows.breach.clear();
    rows.recon.clear();
    settings.clear();
    settings.set('aiAssessment.timeoutSeconds', 20);
    settings.set('aiAssessment.maxAlertDelaySeconds', 60);
    jest.clearAllMocks();
    generateAssessment.mockImplementation(answer);
    rows.recon.set(5, { id: 5, assetId: 1, severity: 'HIGH', assessment: null, notifiedAt: null });
    rows.breach.set(9, { id: 9, assetId: 1, severity: 'CRITICAL', assessment: null, notifiedAt: null });
});

describe('assessAndNotify', () => {
    test('a fresh hit is assessed, then announced with the assessment, then marked notified', async () => {
        const result = await assessAndNotify({ kind: 'recon', id: 5, notify: true, enqueuedAt: NOW }, { now });

        expect(result).toEqual({ assessed: true, notified: true });
        expect(calls).toEqual(['generate', 'recon.setAssessment', 'notifyRecon', 'recon.markNotified']);
        expect(notifyReconFinding.mock.calls[0][0].assessment.risk).toBe('HIGH');
        expect(generateAssessment).toHaveBeenCalledWith('recon', expect.objectContaining({ id: 5 }), expect.anything(), {
            timeoutMs: 20_000,
        });
    });

    test('a hit already notified is never announced twice', async () => {
        rows.breach.get(9).notifiedAt = '2026-12-16T00:00:00Z';
        const result = await assessAndNotify({ kind: 'breach', id: 9, notify: true, enqueuedAt: NOW }, { now });
        expect(result.skipped).toBe('already notified');
        expect(notifyBreachIncident).not.toHaveBeenCalled();
    });

    test('a job older than the max alert delay announces at once and hands assessment to a later job', async () => {
        const result = await assessAndNotify(
            { kind: 'breach', id: 9, notify: true, enqueuedAt: NOW - 61_000 },
            { now }
        );
        expect(result).toEqual({ assessed: false, notified: true });
        expect(calls).toEqual(['notifyBreach', 'breach.markNotified']);
        expect(generateAssessment).not.toHaveBeenCalled();
        expect(enqueue).toHaveBeenCalledWith(
            'intel.assessAndNotify',
            expect.objectContaining({ kind: 'breach', id: 9, notify: false }),
            expect.objectContaining({ priority: 0 })
        );
    });

    test('a burst of late jobs with a model that never answers alerts every hit without calling it', async () => {
        generateAssessment.mockImplementation(() => new Promise(() => {}));
        for (let id = 100; id < 110; id += 1) {
            rows.recon.set(id, { id, assetId: 1, severity: 'HIGH', assessment: null, notifiedAt: null });
        }
        for (let id = 100; id < 110; id += 1) {
            await assessAndNotify({ kind: 'recon', id, notify: true, enqueuedAt: NOW - 120_000 }, { now });
        }
        expect(notifyReconFinding).toHaveBeenCalledTimes(10);
        expect(generateAssessment).not.toHaveBeenCalled();
    });

    test('a store error while assessing still sends the alert', async () => {
        reconStore.setAssessment.mockRejectedValueOnce(new Error('db blip'));
        const result = await assessAndNotify({ kind: 'recon', id: 5, notify: true, enqueuedAt: NOW }, { now });
        expect(result.notified).toBe(true);
        expect(notifyReconFinding).toHaveBeenCalled();
        expect(calls).toContain('recon.markNotified');
    });

    test('assessment switched off still announces, and stores nothing', async () => {
        generateAssessment.mockResolvedValueOnce(null);
        const result = await assessAndNotify({ kind: 'recon', id: 5, notify: true, enqueuedAt: NOW }, { now });
        expect(result).toEqual({ assessed: false, notified: true });
        expect(reconStore.setAssessment).not.toHaveBeenCalled();
        expect(notifyReconFinding).toHaveBeenCalled();
    });

    test('a row gone before the job runs ends quietly', async () => {
        const result = await assessAndNotify({ kind: 'recon', id: 404, notify: true, enqueuedAt: NOW }, { now });
        expect(result).toEqual({ assessed: false, notified: false, skipped: 'gone' });
        expect(notifyReconFinding).not.toHaveBeenCalled();
    });

    test('regenerate overwrites an existing assessment and alerts no one', async () => {
        rows.recon.get(5).assessment = { summary: 'old', risk: 'LOW' };
        rows.recon.get(5).notifiedAt = '2026-12-16T00:00:00Z';
        const result = await assessAndNotify({ kind: 'recon', id: 5, notify: false, force: true, enqueuedAt: NOW }, { now });
        expect(result).toEqual({ assessed: true, notified: false });
        expect(rows.recon.get(5).assessment.summary).toBe('s');
        expect(notifyReconFinding).not.toHaveBeenCalled();
    });

    test('an escalation keeps the existing assessment instead of regenerating', async () => {
        rows.breach.get(9).assessment = { summary: 'kept', risk: 'HIGH' };
        await assessAndNotify({ kind: 'breach', id: 9, notify: true, enqueuedAt: NOW }, { now });
        expect(generateAssessment).not.toHaveBeenCalled();
        expect(notifyBreachIncident.mock.calls[0][0].assessment.summary).toBe('kept');
    });

    test('a notifier that throws still marks the hit notified, so it does not loop', async () => {
        notifyReconFinding.mockRejectedValueOnce(new Error('all channels down'));
        const result = await assessAndNotify({ kind: 'recon', id: 5, notify: true, enqueuedAt: NOW }, { now });
        expect(result.notified).toBe(true);
        expect(calls).toContain('recon.markNotified');
        // Which channels it reached is unknown, so none is claimed.
        expect(reconStore.markNotified).toHaveBeenCalledWith(5, null);
    });

    test('the channels each alert reached are recorded with it', async () => {
        const channels = [{ channel: 'slack', ok: true }, { channel: 'telegram', ok: false }];
        notifyBreachIncident.mockResolvedValueOnce(channels);
        await assessAndNotify({ kind: 'breach', id: 9, notify: true, enqueuedAt: NOW }, { now });
        expect(breachStore.markNotified).toHaveBeenCalledWith(9, channels);
    });

    test('a deleted asset does not stop the alert', async () => {
        getAsset.mockResolvedValueOnce(null);
        const result = await assessAndNotify({ kind: 'breach', id: 9, notify: true, enqueuedAt: NOW }, { now });
        expect(result.notified).toBe(true);
    });
});

describe('enqueueAssessment', () => {
    test('stamps the enqueue time onto the job', async () => {
        await enqueueAssessment({ kind: 'recon', id: 5, notify: true });
        const [queue, data] = enqueue.mock.calls[0];
        expect(queue).toBe('intel.assessAndNotify');
        expect(data).toMatchObject({ kind: 'recon', id: 5, notify: true, force: false });
        expect(typeof data.enqueuedAt).toBe('number');
    });

    test('jobs that alert go ahead of console-only assessments', async () => {
        await enqueueAssessment({ kind: 'recon', id: 5, notify: true });
        await enqueueAssessment({ kind: 'recon', id: 6, notify: false });
        const [alerting, quiet] = enqueue.mock.calls.map(c => c[2].priority);
        expect(alerting).toBeGreaterThan(quiet);
    });

    test('a refused job is treated as a failure, not silently dropped', async () => {
        enqueue.mockResolvedValueOnce({ accepted: false, jobId: null });
        await expect(enqueueAssessment({ kind: 'recon', id: 5, notify: true })).rejects.toThrow(/refused/);
    });
});
