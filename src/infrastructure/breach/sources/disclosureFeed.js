/**
 * Public breach-disclosure feed — placeholder for the fourth open source.
 *
 * The intent is a free, public feed of newly disclosed breaches (an RSS/JSON
 * endpoint) that Atalaia polls and matches against monitored assets, with no
 * corporate contract. The concrete feed format is not yet wired, so the source
 * is registered but deliberately not collectable: unconfiguredReason() always
 * returns a reason, so it shows in the sources list with a clear "not yet
 * implemented" status and the collect job never treats its silence as a clean
 * result. Replace the body of fetch() and loosen unconfiguredReason() once a
 * feed endpoint and its parsing are decided.
 */

/**
 * Never ready yet: a non-null reason keeps it out of collectableSources() and
 * visible-but-skipped in the console, rather than silently returning nothing.
 */
export function unconfiguredReason() {
    return 'Disclosure feed connector not yet implemented';
}

/** Deferred: no feed format wired. Returns nothing until implemented. */
export async function fetch() {
    return [];
}
