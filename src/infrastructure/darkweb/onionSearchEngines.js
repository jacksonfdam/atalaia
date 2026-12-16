/**
 * The onion search engines Atalaia can query, one list.
 *
 * Query templates from apurvsinghgautam/robin (search.py), MIT licence. Each
 * is an onion host and a URL with `{query}` where the encoded terms go. The
 * dark-web catalog says which are online today; an engine it marks OFFLINE is
 * skipped, and a catalog engine with no template here is reported as known but
 * not queryable rather than guessed at.
 */

export const ONION_ENGINES = Object.freeze([
    { name: 'Ahmia', host: 'juhanurmihxlp77nkq76byazcldy2hlmovfu2epvl5ankdibsot4csyd.onion', queryTemplate: 'http://juhanurmihxlp77nkq76byazcldy2hlmovfu2epvl5ankdibsot4csyd.onion/search/?q={query}' },
    { name: 'OnionLand', host: '3bbad7fauom4d6sgppalyqddsqbf5u5p56b5k5uk2zxsy3d6ey2jobad.onion', queryTemplate: 'http://3bbad7fauom4d6sgppalyqddsqbf5u5p56b5k5uk2zxsy3d6ey2jobad.onion/search?q={query}' },
    { name: 'Torgle', host: 'iy3544gmoeclh5de6gez2256v6pjh4omhpqdh2wpeeppjtvqmjhkfwad.onion', queryTemplate: 'http://iy3544gmoeclh5de6gez2256v6pjh4omhpqdh2wpeeppjtvqmjhkfwad.onion/torgle/?query={query}' },
    { name: 'Amnesia', host: 'amnesia7u5odx5xbwtpnqk3edybgud5bmiagu75bnqx2crntw5kry7ad.onion', queryTemplate: 'http://amnesia7u5odx5xbwtpnqk3edybgud5bmiagu75bnqx2crntw5kry7ad.onion/search?query={query}' },
    { name: 'Kaizer', host: 'kaizerwfvp5gxu6cppibp7jhcqptavq3iqef66wbxenh6a2fklibdvid.onion', queryTemplate: 'http://kaizerwfvp5gxu6cppibp7jhcqptavq3iqef66wbxenh6a2fklibdvid.onion/search?q={query}' },
    { name: 'Anima', host: 'anima4ffe27xmakwnseih3ic2y7y3l6e7fucwk4oerdn4odf7k74tbid.onion', queryTemplate: 'http://anima4ffe27xmakwnseih3ic2y7y3l6e7fucwk4oerdn4odf7k74tbid.onion/search?q={query}' },
    { name: 'Tornado', host: 'tornadoxn3viscgz647shlysdy7ea5zqzwda7hierekeuokh5eh5b3qd.onion', queryTemplate: 'http://tornadoxn3viscgz647shlysdy7ea5zqzwda7hierekeuokh5eh5b3qd.onion/search?q={query}' },
    { name: 'TorNet', host: 'tornetupfu7gcgidt33ftnungxzyfq2pygui5qdoyss34xbgx2qruzid.onion', queryTemplate: 'http://tornetupfu7gcgidt33ftnungxzyfq2pygui5qdoyss34xbgx2qruzid.onion/search?q={query}' },
    { name: 'Torland', host: 'torlbmqwtudkorme6prgfpmsnile7ug2zm4u3ejpcncxuhpu4k2j4kyd.onion', queryTemplate: 'http://torlbmqwtudkorme6prgfpmsnile7ug2zm4u3ejpcncxuhpu4k2j4kyd.onion/index.php?a=search&q={query}' },
    { name: 'Find Tor', host: 'findtorroveq5wdnipkaojfpqulxnkhblymc7aramjzajcvpptd4rjqd.onion', queryTemplate: 'http://findtorroveq5wdnipkaojfpqulxnkhblymc7aramjzajcvpptd4rjqd.onion/search?q={query}' },
    { name: 'Excavator', host: '2fd6cemt4gmccflhm6imvdfvli3nf7zn6rfrwpsy7uhxrgbypvwf5fad.onion', queryTemplate: 'http://2fd6cemt4gmccflhm6imvdfvli3nf7zn6rfrwpsy7uhxrgbypvwf5fad.onion/search?query={query}' },
    { name: 'Onionway', host: 'oniwayzz74cv2puhsgx4dpjwieww4wdphsydqvf5q7eyz4myjvyw26ad.onion', queryTemplate: 'http://oniwayzz74cv2puhsgx4dpjwieww4wdphsydqvf5q7eyz4myjvyw26ad.onion/search.php?s={query}' },
    { name: 'Tor66', host: 'tor66sewebgixwhcqfnp5inzp5x5uohhdy3kvtnyfxc2e5mxiuh34iid.onion', queryTemplate: 'http://tor66sewebgixwhcqfnp5inzp5x5uohhdy3kvtnyfxc2e5mxiuh34iid.onion/search?q={query}' },
    { name: 'OSS', host: '3fzh7yuupdfyjhwt3ugzqqof6ulbcl27ecev33knxe3u7goi3vfn2qqd.onion', queryTemplate: 'http://3fzh7yuupdfyjhwt3ugzqqof6ulbcl27ecev33knxe3u7goi3vfn2qqd.onion/oss/index.php?search={query}' },
    { name: 'Torgol', host: 'torgolnpeouim56dykfob6jh5r2ps2j73enc42s2um4ufob3ny4fcdyd.onion', queryTemplate: 'http://torgolnpeouim56dykfob6jh5r2ps2j73enc42s2um4ufob3ny4fcdyd.onion/?q={query}' },
    { name: 'The Deep Searches', host: 'searchgf7gdtauh7bhnbyed4ivxqmuoat3nm6zfrg3ymkq6mtnpye3ad.onion', queryTemplate: 'http://searchgf7gdtauh7bhnbyed4ivxqmuoat3nm6zfrg3ymkq6mtnpye3ad.onion/search?q={query}' },
].map(Object.freeze));

/**
 * The engine's search URL for a query. Encoded as one parameter value, so a
 * query can neither add parameters nor change the host.
 * @param {{ queryTemplate: string }} engine
 * @param {string} query
 * @returns {string}
 */
export function engineQueryUrl(engine, query) {
    return engine.queryTemplate.replace('{query}', () => encodeURIComponent(String(query ?? '').trim()).replace(/%20/g, '+'));
}

/**
 * Cross-check the engines against the catalog's `search_engines` rows.
 * @param {Array<{ name: string, host: string|null, status: string }>} catalogRows
 * @returns {{ queryable: Array<object>, skipped: Array<{ name: string, reason: 'offline' }>, knownNotQueryable: Array<{ name: string, host: string }> }}
 */
export function activeEngines(catalogRows = []) {
    const byHost = new Map((catalogRows ?? []).filter(r => r?.host).map(r => [r.host.toLowerCase(), r]));
    const queryable = [];
    const skipped = [];
    for (const engine of ONION_ENGINES) {
        if (byHost.get(engine.host)?.status === 'OFFLINE') skipped.push({ name: engine.name, reason: 'offline' });
        else queryable.push(engine);
    }
    const ours = new Set(ONION_ENGINES.map(e => e.host));
    const knownNotQueryable = [...byHost.entries()]
        .filter(([host]) => host.endsWith('.onion') && !ours.has(host))
        .map(([host, r]) => ({ name: r.name, host }));
    return { queryable, skipped, knownNotQueryable };
}
