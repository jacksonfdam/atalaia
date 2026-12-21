import { jest } from '@jest/globals';
import { sendSurfaceAlerts } from '#app/application/sendSurfaceAlerts.js';

/** Owed registration alerts: sent from the database, cleared only once they went out. */

const ns = (over = {}) => ({ assetId: 1, assetValue: 'acme.com', runId: 5, added: ['evil.net'], removed: ['ns2.acme.com'], changeIds: [10, 11], ...over });
const expiry = (over = {}) => ({ itemId: 7, assetId: 1, assetValue: 'acme.com', date: '2027-01-05', daysLeft: 16, ...over });

function deps({ owed = { nameservers: [], expiries: [] }, notify, settings = {} } = {}) {
    const values = { 'reconMonitor.registrationAlertsEnabled': true, 'reconMonitor.expiryWarnDays': 30, ...settings };
    return {
        getSetting: jest.fn(async key => values[key]),
        owedSurfaceAlerts: jest.fn(async () => owed),
        clearSurfaceAlerts: jest.fn(async () => {}),
        notifySurfaceAlert: notify ?? jest.fn(async () => [{ channel: 'slack', ok: true }]),
    };
}

describe('sendSurfaceAlerts', () => {
    test('does nothing while registration alerts are off', async () => {
        const d = deps({ owed: { nameservers: [ns()], expiries: [] }, settings: { 'reconMonitor.registrationAlertsEnabled': false } });
        expect(await sendSurfaceAlerts(d)).toEqual({ sent: 0, failed: 0 });
        expect(d.notifySurfaceAlert).not.toHaveBeenCalled();
        // The silenced nameserver change is dropped, not kept to fire later; an expiry is current state and stays.
        expect(d.clearSurfaceAlerts).toHaveBeenCalledWith({ changeIds: [10, 11] });
    });

    test('sends a nameserver change and clears exactly its changes', async () => {
        const d = deps({ owed: { nameservers: [ns()], expiries: [] } });
        expect(await sendSurfaceAlerts(d)).toEqual({ sent: 1, failed: 0 });
        expect(d.notifySurfaceAlert).toHaveBeenCalledWith(expect.objectContaining({ type: 'nameservers', assetValue: 'acme.com', added: ['evil.net'], removed: ['ns2.acme.com'] }));
        expect(d.clearSurfaceAlerts).toHaveBeenCalledWith({ changeIds: [10, 11] });
    });

    test('sends an expiry warning once and clears that item', async () => {
        const d = deps({ owed: { nameservers: [], expiries: [expiry()] } });
        await sendSurfaceAlerts(d);
        expect(d.notifySurfaceAlert).toHaveBeenCalledWith(expect.objectContaining({ type: 'expiry', date: '2027-01-05', daysLeft: 16 }));
        expect(d.clearSurfaceAlerts).toHaveBeenCalledWith({ itemIds: [7] });
    });

    test('only expiries confirmed in the given run are asked for', async () => {
        const d = deps();
        await sendSurfaceAlerts({ ...d, runId: 42 });
        expect(d.owedSurfaceAlerts).toHaveBeenCalledWith({ warnDays: 30, seenInRunId: 42 });
    });

    test('reads the warning window from the setting', async () => {
        const d = deps({ settings: { 'reconMonitor.expiryWarnDays': 45 } });
        await sendSurfaceAlerts(d);
        expect(d.owedSurfaceAlerts).toHaveBeenCalledWith({ warnDays: 45, seenInRunId: undefined });
    });

    test('an unusable window falls back to 30 days', async () => {
        const d = deps({ settings: { 'reconMonitor.expiryWarnDays': 'soon' } });
        await sendSurfaceAlerts(d);
        expect(d.owedSurfaceAlerts).toHaveBeenCalledWith({ warnDays: 30, seenInRunId: undefined });
    });

    test('every channel failing leaves the alert owed', async () => {
        const d = deps({ owed: { nameservers: [ns()], expiries: [] }, notify: jest.fn(async () => [{ channel: 'slack', ok: false }, { channel: 'teams', ok: false }]) });
        expect(await sendSurfaceAlerts(d)).toEqual({ sent: 0, failed: 1 });
        expect(d.clearSurfaceAlerts).not.toHaveBeenCalled();
    });

    test('one channel working is enough to clear it', async () => {
        const d = deps({ owed: { nameservers: [ns()], expiries: [] }, notify: jest.fn(async () => [{ channel: 'slack', ok: false }, { channel: 'teams', ok: true }]) });
        expect(await sendSurfaceAlerts(d)).toEqual({ sent: 1, failed: 0 });
        expect(d.clearSurfaceAlerts).toHaveBeenCalledTimes(1);
    });

    test('no channel configured clears it, so it does not queue for ever', async () => {
        const d = deps({ owed: { nameservers: [ns()], expiries: [expiry()] }, notify: jest.fn(async () => []) });
        expect(await sendSurfaceAlerts(d)).toEqual({ sent: 2, failed: 0 });
        expect(d.clearSurfaceAlerts).toHaveBeenCalledTimes(2);
    });

    test('one alert throwing does not stop the others', async () => {
        const notify = jest.fn()
            .mockRejectedValueOnce(new Error('boom'))
            .mockResolvedValueOnce([{ channel: 'slack', ok: true }]);
        const d = deps({ owed: { nameservers: [ns()], expiries: [expiry()] }, notify });
        expect(await sendSurfaceAlerts(d)).toEqual({ sent: 1, failed: 1 });
        expect(d.clearSurfaceAlerts).toHaveBeenCalledTimes(1);
        expect(d.clearSurfaceAlerts).toHaveBeenCalledWith({ itemIds: [7] });
    });
});
