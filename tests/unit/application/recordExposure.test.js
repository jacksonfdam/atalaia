import { jest } from '@jest/globals';

/**
 * recordExposure hands every new or escalating incident to the assess-and-notify
 * job; it alerts directly only when the queue cannot take the job.
 */

const incidents = new Map();
const upsertIncident = jest.fn();
const createFinding = jest.fn(async input => ({ id: 1, ...input }));
const clearNotified = jest.fn(async () => {});
const markNotified = jest.fn(async () => {});
const enqueueAssessment = jest.fn(async () => ({ accepted: true, jobId: 'j' }));
const notifyBreachIncident = jest.fn(async () => {});

jest.unstable_mockModule('../../../src/infrastructure/breach/incidentStore.js', () => ({ upsertIncident, clearNotified, markNotified }));
jest.unstable_mockModule('../../../src/infrastructure/breach/breachFindingStore.js', () => ({ createFinding }));
jest.unstable_mockModule('../../../src/application/assessAndNotify.js', () => ({ enqueueAssessment }));
jest.unstable_mockModule('../../../src/infrastructure/notifiers/breachNotify.js', () => ({ notifyBreachIncident }));

const { recordExposure } = await import('../../../src/application/recordExposure.js');

const match = (over = {}) => ({
    assetId: 1,
    assetKind: 'EMAIL',
    assetValue: 'a@acme.com',
    sourceName: 'manual',
    matchKind: 'exact',
    verdict: 'match',
    severity: 'HIGH',
    evidenceHint: 'a@acme.com:••••',
    rawEvidence: 'a@acme.com:hunter2',
    ...over,
});

function incidentResult(id, flags) {
    return { incident: { id, severity: 'HIGH' }, created: false, escalated: false, ...flags };
}

beforeEach(() => {
    jest.clearAllMocks();
    incidents.clear();
    enqueueAssessment.mockResolvedValue({ accepted: true, jobId: 'j' });
});

describe('recordExposure', () => {
    test('a created incident is queued to be assessed and announced', async () => {
        upsertIncident.mockResolvedValue(incidentResult(7, { created: true }));
        await recordExposure([match()]);
        expect(enqueueAssessment).toHaveBeenCalledWith({ kind: 'breach', id: 7, notify: true });
        expect(clearNotified).not.toHaveBeenCalled();
        expect(notifyBreachIncident).not.toHaveBeenCalled();
    });

    test('an escalated incident clears its notified mark before it is queued', async () => {
        upsertIncident.mockResolvedValue(incidentResult(7, { escalated: true }));
        await recordExposure([match()]);
        expect(clearNotified).toHaveBeenCalledWith(7);
        expect(enqueueAssessment).toHaveBeenCalledWith({ kind: 'breach', id: 7, notify: true });
        expect(clearNotified.mock.invocationCallOrder[0]).toBeLessThan(enqueueAssessment.mock.invocationCallOrder[0]);
    });

    test('a ransomware listing is reopenable and carries its date; a reopened incident alerts again', async () => {
        upsertIncident.mockResolvedValue(incidentResult(9, { reopened: true }));
        await recordExposure([match({ signal: 'ransomware_listing', incidentKey: 'ransomware:lockbit', discoveredAt: '2026-12-01T00:00:00Z' })]);
        expect(upsertIncident).toHaveBeenCalledWith(expect.objectContaining({ reopenable: true, discoveredAt: '2026-12-01T00:00:00Z' }));
        expect(clearNotified).toHaveBeenCalledWith(9);
        expect(enqueueAssessment).toHaveBeenCalledWith({ kind: 'breach', id: 9, notify: true });
    });

    test('other findings are not reopenable', async () => {
        upsertIncident.mockResolvedValue(incidentResult(7, {}));
        await recordExposure([match()]);
        expect(upsertIncident).toHaveBeenCalledWith(expect.objectContaining({ reopenable: false }));
    });

    test('the same incident twice in one batch is queued once', async () => {
        upsertIncident
            .mockResolvedValueOnce(incidentResult(7, { created: true }))
            .mockResolvedValueOnce(incidentResult(7, { escalated: true }));
        await recordExposure([match(), match({ severity: 'CRITICAL' })]);
        expect(enqueueAssessment).toHaveBeenCalledTimes(1);
    });

    test('a routine repeat queues nothing', async () => {
        upsertIncident.mockResolvedValue(incidentResult(7, {}));
        await recordExposure([match()]);
        expect(enqueueAssessment).not.toHaveBeenCalled();
    });

    test('with the queue down the incident alerts directly', async () => {
        upsertIncident.mockResolvedValue(incidentResult(7, { created: true }));
        enqueueAssessment.mockRejectedValue(new Error('queue down'));
        await recordExposure([match()]);
        expect(notifyBreachIncident).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
    });

    test('a direct alert is recorded with its channels, so it is not sent twice', async () => {
        const channels = [{ channel: 'discord', ok: true }];
        upsertIncident.mockResolvedValue(incidentResult(7, { created: true }));
        enqueueAssessment.mockRejectedValue(new Error('queue down'));
        notifyBreachIncident.mockResolvedValueOnce(channels);
        await recordExposure([match()]);
        expect(markNotified).toHaveBeenCalledWith(7, channels);
    });
});

describe('recordExposure incident identity', () => {
    test('an item without its own key folds by asset and source', async () => {
        upsertIncident.mockResolvedValue(incidentResult(1, {}));
        await recordExposure([match()]);
        expect(upsertIncident.mock.calls[0][0].fingerprint).toBe('1:manual');
    });

    test('the same listing from two sources shares one incident', async () => {
        upsertIncident.mockResolvedValue(incidentResult(1, {}));
        const key = { incidentKey: 'ransomware:akira:acme.com', incidentTitle: 'Ransomware listing of Acme by Akira' };
        await recordExposure([match({ sourceName: 'ransomwarelive', ...key }), match({ sourceName: 'ransomlook', ...key })]);
        const [first, second] = upsertIncident.mock.calls.map(c => c[0]);
        expect(first.fingerprint).toBe('1:ransomware:akira:acme.com');
        expect(second.fingerprint).toBe(first.fingerprint);
        expect(first.title).toBe('Ransomware listing of Acme by Akira');
    });

    test('a listing by another group is a different incident', async () => {
        upsertIncident.mockResolvedValue(incidentResult(1, {}));
        await recordExposure([
            match({ sourceName: 'ransomwarelive', incidentKey: 'ransomware:akira:acme.com' }),
            match({ sourceName: 'ransomwarelive', incidentKey: 'ransomware:play:acme.com' }),
        ]);
        const [a, b] = upsertIncident.mock.calls.map(c => c[0].fingerprint);
        expect(a).not.toBe(b);
    });
});
