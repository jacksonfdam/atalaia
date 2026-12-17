/**
 * deepdarkCTI publishes its lists as Markdown tables. The parser turns one
 * category file into catalog entries and never trusts the table's shape: rows
 * without a link are skipped, cells are trimmed, and per-category columns land
 * in `extra`.
 */
import { test, expect, describe } from '@jest/globals';
import { CATALOG_CATEGORIES, parseCategory } from '#app/infrastructure/darkweb/deepdarkCatalog.js';

const ONION = 'juhanurmihxlp77nkq76byazcldy2hlmovfu2epvl5ankdibsot4csyd.onion';

describe('CATALOG_CATEGORIES', () => {
    test('is the one list of category files', () => {
        const names = CATALOG_CATEGORIES.map(c => c.category);
        expect(names).toEqual(expect.arrayContaining(['search_engines', 'ransomware_gang', 'defacement', 'cve_most_exploited', 'forum', 'markets']));
        for (const c of CATALOG_CATEGORIES) expect(c.file).toBe(`${c.category}.md`);
    });
});

describe('parseCategory', () => {
    test('reads a search engine row', () => {
        const md = `|Name|Status|\n| ------ | ------ |\n|[Ahmia](http://${ONION})|ONLINE|\n|[Gone](http://abc.onion/)|OFFLINE|\n`;
        const entries = parseCategory('search_engines', md);
        expect(entries).toEqual([
            expect.objectContaining({ category: 'search_engines', name: 'Ahmia', url: `http://${ONION}`, host: ONION, isOnion: true, status: 'ONLINE', rssUrl: null }),
            expect.objectContaining({ name: 'Gone', status: 'OFFLINE' }),
        ]);
    });

    test('keeps the RSS feed column of a ransomware row', () => {
        const md = '|Name|Status|User:Password|Tox ID or other channel|RSS Feed|\n| - | - | - | - | - |\n|[Ransomfeed](https://ransom.insicurezzadigitale.com/index.php)|ONLINE|||https://ransomfeed.it/rss.php|\n';
        const [entry] = parseCategory('ransomware_gang', md);
        expect(entry).toMatchObject({ name: 'Ransomfeed', isOnion: false, status: 'ONLINE', rssUrl: 'https://ransomfeed.it/rss.php' });
    });

    test('reads the CVE table into extra, with no link required', () => {
        const md = '|Vendor|CVE|Type|PoC|\n| ------ | ------ | ------ | ------ |\n|Atlassian |CVE-2023-22527 |Remote Code Execution (RCE) |https://github.com/VNCERT-CC/CVE-2023-22527-confluence|\n';
        const [entry] = parseCategory('cve_most_exploited', md);
        expect(entry).toMatchObject({
            name: 'CVE-2023-22527',
            url: 'https://github.com/VNCERT-CC/CVE-2023-22527-confluence',
            extra: { vendor: 'Atlassian', cve: 'CVE-2023-22527', type: 'Remote Code Execution (RCE)', poc: 'https://github.com/VNCERT-CC/CVE-2023-22527-confluence' },
        });
    });

    test('skips header, separator and link-less rows, and tolerates padded cells', () => {
        const md = [
            '| Name                 | Status           | Description |',
            '| -------------------- | ---------------- | ----------- |',
            '|   [Dread](http://dread.onion/)   |   ONLINE   |  forum  |',
            '| no link here | ONLINE | x |',
            'free text that is not a table',
        ].join('\n');
        const entries = parseCategory('forum', md);
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({ name: 'Dread', status: 'ONLINE', extra: { description: 'forum' } });
    });

    test('an unknown status is UNKNOWN', () => {
        const [entry] = parseCategory('search_engines', '|Name|Status|\n|-|-|\n|[X](http://x.onion)|maybe|\n');
        expect(entry.status).toBe('UNKNOWN');
    });

    test('a Telegram row keys on the t.me link', () => {
        const md = '|Telegram|Status|Name|\n|-|-|-|\n|https://t.me/somechannel|ONLINE|Some Channel|\n';
        const [entry] = parseCategory('telegram_infostealer', md);
        expect(entry).toMatchObject({ name: 'Some Channel', url: 'https://t.me/somechannel', host: 't.me', status: 'ONLINE' });
    });

    test('garbage yields no entries rather than throwing', () => {
        expect(parseCategory('search_engines', '')).toEqual([]);
        expect(parseCategory('search_engines', '<html>404</html>')).toEqual([]);
    });

    test('repairs the malformed links found in the real lists', () => {
        const md = [
            '|Name|Status|User:Password|Tox ID or other channel|RSS Feed|',
            '| - | - | - | - | - |',
            '|[BIT (Support page)](mmcbkgua72og66w4[.]onion)|ONLINE||||',
            '|[FALCON](http://i7loab6t.onion|ONLINE||||',
            '|[HUNTERS]( https://hunters55rdx.onion)|ONLINE||||',
        ].join('\n');
        const urls = parseCategory('ransomware_gang', md).map(e => e.url);
        expect(urls).toEqual(['http://mmcbkgua72og66w4.onion', 'http://i7loab6t.onion', 'https://hunters55rdx.onion']);
    });

    test('keeps a link text that has brackets in it', () => {
        const [entry] = parseCategory('discord', '|Name|Status|Description|\n|-|-|-|\n|[_db [breach]](https://discord.gg/abc)|ONLINE||\n');
        expect(entry.name).toBe('_db [breach]');
    });

    test('names a bare-link row by its description', () => {
        const [entry] = parseCategory('twitter_threat_actors', '|Link| Description | Category | Status |\n|-|-|-|-|\n|https://x.com/lockbitsupp|LockBit support|Ransomware|ONLINE|\n');
        expect(entry).toMatchObject({ name: 'LockBit support', url: 'https://x.com/lockbitsupp', status: 'ONLINE' });
    });

    test('a row missing its leading pipe does not end the table', () => {
        const md = '|Name|Status|\n|-|-|\n|[A](http://a.onion)|ONLINE|\n[B](https://b.example)|ONLINE|\n|[C](http://c.onion)|OFFLINE|\n';
        expect(parseCategory('search_engines', md).map(e => e.name)).toEqual(['A', 'B', 'C']);
    });
});

