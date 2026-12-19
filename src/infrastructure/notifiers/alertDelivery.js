/**
 * The record of which channels one alert reached, shared by the breach and
 * recon notifiers.
 *
 * Each channel sender resolves to `true` (sent), `false` (configured, but the
 * send failed) or `undefined` (not configured, so nothing was attempted). The
 * senders catch their own errors, so a rejected promise is treated as a failure
 * too rather than lost.
 */

/** The instant-alert channels, in the order the console lists them. */
export const ALERT_CHANNELS = Object.freeze(['slack', 'teams', 'discord', 'telegram']);

/**
 * @param {Record<string, Promise<boolean|undefined>>} sends - one promise per channel name
 * @returns {Promise<Array<{ channel: string, ok: boolean }>>} configured channels only
 */
export async function deliver(sends) {
    const names = Object.keys(sends);
    const settled = await Promise.allSettled(names.map(name => sends[name]));
    return settled.flatMap((result, i) => {
        if (result.status === 'rejected') return [{ channel: names[i], ok: false }];
        if (result.value === undefined) return [];
        return [{ channel: names[i], ok: result.value === true }];
    });
}
