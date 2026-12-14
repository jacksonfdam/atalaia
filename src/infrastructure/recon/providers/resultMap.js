/**
 * Map arbitrary provider rows to the common { url, title, snippet } result,
 * dropping rows with no URL.
 *
 * Its own module, separate from searchHttp, so a connector test can stub the
 * network (requestJson) while this mapping — the thing under test — runs for real.
 *
 * @param {unknown} rows
 * @param {(row: any) => { url?: string, title?: string, snippet?: string }} pick
 * @returns {Array<{ url: string, title: string|null, snippet: string|null }>}
 */
export function toResults(rows, pick) {
    if (!Array.isArray(rows)) return [];
    return rows
        .map(pick)
        .filter(r => r && r.url)
        .map(r => ({ url: r.url, title: r.title ?? null, snippet: r.snippet ?? null }));
}
