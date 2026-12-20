import { owedSurfaceAlerts, clearSurfaceAlerts } from '../infrastructure/recon/surfaceStore.js';
import { notifySurfaceAlert } from '../infrastructure/notifiers/reconNotify.js';
import { getSetting } from '../infrastructure/settings.js';
import logger from '../infrastructure/logger.js';

const DEFAULT_WARN_DAYS = 30;

/**
 * Send the registration alerts the surface runs owe: a changed nameserver set,
 * and a domain whose expiry is near.
 *
 * What is owed is read from the database, never carried in memory, and cleared
 * only after the send, so a restart between the two repeats nothing and loses
 * nothing. An alert counts as delivered when at least one channel took it, or
 * when no channel is configured at all (so it does not queue for ever); it stays
 * owed when every configured channel failed. One alert failing never stops the rest.
 *
 * @param {object} [deps]
 * @returns {Promise<{ sent: number, failed: number }>}
 */
export async function sendSurfaceAlerts(deps = {}) {
    const d = { getSetting, owedSurfaceAlerts, clearSurfaceAlerts, notifySurfaceAlert, ...deps };
    if (!(await d.getSetting('reconMonitor.registrationAlertsEnabled'))) return { sent: 0, failed: 0 };

    const configured = Number(await d.getSetting('reconMonitor.expiryWarnDays'));
    const warnDays = Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_WARN_DAYS;
    const owed = await d.owedSurfaceAlerts({ warnDays });

    const queue = [
        ...owed.nameservers.map(a => ({
            alert: { type: 'nameservers', assetValue: a.assetValue, added: a.added, removed: a.removed },
            clear: { changeIds: a.changeIds },
        })),
        ...owed.expiries.map(a => ({
            alert: { type: 'expiry', assetValue: a.assetValue, date: a.date, daysLeft: a.daysLeft },
            clear: { itemIds: [a.itemId] },
        })),
    ];

    let sent = 0;
    let failed = 0;
    for (const { alert, clear } of queue) {
        try {
            const results = await d.notifySurfaceAlert(alert);
            if (results.length > 0 && !results.some(r => r.ok)) {
                failed += 1;
                logger.warn({ alert: alert.type, asset: alert.assetValue }, 'Every channel failed; the registration alert stays owed');
                continue;
            }
            await d.clearSurfaceAlerts(clear);
            sent += 1;
        } catch (err) {
            failed += 1;
            logger.error({ err: err.message, alert: alert.type, asset: alert.assetValue }, 'Registration alert failed');
        }
    }
    return { sent, failed };
}
