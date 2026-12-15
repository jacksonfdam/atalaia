import { jest } from '@jest/globals';

/**
 * Reddit community feed.
 *
 * rss-parser is mocked so no test touches a real Reddit endpoint. The fixtures
 * are the *parsed* shape rss-parser hands back (an object with an `items`
 * array), one per listing URL, which is all this feed reads.
 */

const parseURL = jest.fn();
jest.unstable_mockModule('rss-parser', () => ({
    default: class {
        parseURL = parseURL;
    },
}));

const { fetch, redditUrls, toListingUrl, DEFAULT_FEED } = await import(
    '#app/infrastructure/feeds/redditFeed.js'
);
const { listFeeds } = await import('#app/infrastructure/feeds/feedRegistry.js');

// One subreddit's `new` listing.
const HACKERALERTS = {
    items: [
        {
            title: 'Critical RCE in Foo — CVE-2026-1000',
            contentSnippet: 'Unauthenticated remote code execution.',
            link: 'https://www.reddit.com/r/HackerAlerts/comments/aaa/',
            isoDate: '2026-12-10T10:00:00.000Z',
        },
        {
            title: 'New bug in Bar',
            contentSnippet: 'The vendor assigned a CVSS 5.4 to CVE-2026-2000.',
            link: 'https://www.reddit.com/r/HackerAlerts/comments/bbb/',
            isoDate: '2026-12-11T10:00:00.000Z',
        },
        {
            // No CVE anywhere — dropped, the pipeline cannot correlate it.
            title: 'My thoughts on password managers',
            contentSnippet: 'A long opinion piece with no advisory in it.',
            link: 'https://www.reddit.com/r/HackerAlerts/comments/ccc/',
            isoDate: '2026-12-12T10:00:00.000Z',
        },
        {
            // Same CVE a combined listing also carries, here only as Low.
            title: 'Low severity note about CVE-2026-9000',
            contentSnippet: 'Minor information disclosure.',
            link: 'https://www.reddit.com/r/HackerAlerts/comments/ddd/',
            isoDate: '2026-12-12T11:00:00.000Z',
        },
    ],
};

// A combined /r/a+b/new/.rss listing.
const COMBINED = {
    items: [
        {
            // Duplicate of HackerAlerts' CVE-2026-1000: same severity, kept once.
            title: 'RCE in Foo again — CVE-2026-1000',
            contentSnippet: 'Mirror of the earlier report.',
            link: 'https://www.reddit.com/r/netsec/comments/eee/',
            isoDate: '2026-12-10T12:00:00.000Z',
        },
        {
            // Same CVE as the Low note above, but scored Critical here — wins.
            title: 'CVE-2026-9000 is worse than reported',
            contentSnippet: 'Proof of concept shows CVSS 9.1 impact.',
            link: 'https://www.reddit.com/r/blueteamsec/comments/fff/',
            isoDate: '2026-12-13T09:00:00.000Z',
        },
    ],
};

const HACKERALERTS_URL = 'https://www.reddit.com/r/HackerAlerts/new/.rss';
const COMBINED_URL = 'https://www.reddit.com/r/netsec+blueteamsec/new/.rss';

beforeEach(() => {
    parseURL.mockReset();
    parseURL.mockImplementation(url => {
        if (url === HACKERALERTS_URL) return Promise.resolve(HACKERALERTS);
        if (url === COMBINED_URL) return Promise.resolve(COMBINED);
        return Promise.resolve({ items: [] });
    });
    delete process.env.REDDIT_FEEDS;
});

afterEach(() => {
    delete process.env.REDDIT_FEEDS;
});

describe('the registry', () => {
    test('reddit is listed, off by default, and points at REDDIT_FEEDS', async () => {
        const reddit = (await listFeeds()).find(feed => feed.name === 'reddit');

        expect(reddit).toBeDefined();
        expect(reddit.defaultEnabled).toBe(false);
        expect(reddit.disabledReason).toMatch(/REDDIT_FEEDS/);
    });
});

describe('toListingUrl — shorthand expansion', () => {
    test('a bare subreddit becomes its new listing', () => {
        expect(toListingUrl('netsec')).toBe('https://www.reddit.com/r/netsec/new/.rss');
    });

    test('an r/ prefix (with or without a slash) is stripped', () => {
        expect(toListingUrl('r/netsec')).toBe('https://www.reddit.com/r/netsec/new/.rss');
        expect(toListingUrl('/r/netsec')).toBe('https://www.reddit.com/r/netsec/new/.rss');
    });

    test('a full URL is used as-is, so combined/search/thread URLs all work', () => {
        const search = 'https://www.reddit.com/r/netsec/search.rss?q=cve&restrict_sr=1&sort=new';
        const thread = 'https://www.reddit.com/r/netsec/comments/abc123/.rss';
        expect(toListingUrl(COMBINED_URL)).toBe(COMBINED_URL);
        expect(toListingUrl(search)).toBe(search);
        expect(toListingUrl(thread)).toBe(thread);
    });

    test('blanks and invalid shorthand are dropped', () => {
        expect(toListingUrl('')).toBeNull();
        expect(toListingUrl('   ')).toBeNull();
        expect(toListingUrl('not a subreddit!')).toBeNull();
    });
});

describe('redditUrls — reading the env list', () => {
    test('defaults to r/HackerAlerts when unset', () => {
        expect(redditUrls(undefined)).toEqual([DEFAULT_FEED]);
        expect(redditUrls('   ')).toEqual([DEFAULT_FEED]);
    });

    test('reads a comma- or newline-separated list, expanding shorthand', () => {
        expect(redditUrls('netsec, r/blueteam')).toEqual([
            'https://www.reddit.com/r/netsec/new/.rss',
            'https://www.reddit.com/r/blueteam/new/.rss',
        ]);
        expect(redditUrls('netsec\nblueteam')).toEqual([
            'https://www.reddit.com/r/netsec/new/.rss',
            'https://www.reddit.com/r/blueteam/new/.rss',
        ]);
    });

    test('mixes shorthand with full URLs, drops blanks and junk, and de-dups', () => {
        const raw = `netsec, ${COMBINED_URL}, , bad name!, netsec`;
        expect(redditUrls(raw)).toEqual([
            'https://www.reddit.com/r/netsec/new/.rss',
            COMBINED_URL,
        ]);
    });
});

describe('fetch — what survives', () => {
    test('keeps only CVE-bearing posts and assigns severity from the post', async () => {
        process.env.REDDIT_FEEDS = HACKERALERTS_URL;
        const vulns = await fetch();
        const byCve = Object.fromEntries(vulns.map(v => [v.cveId, v]));

        // The opinion piece with no CVE is gone.
        expect(vulns).toHaveLength(3);

        // Severity word in the title.
        expect(byCve['CVE-2026-1000'].severity).toBe('CRITICAL');
        // CVSS score spelled out in the body.
        expect(byCve['CVE-2026-2000'].severity).toBe('MEDIUM');
        expect(byCve['CVE-2026-2000'].cvssScore).toBe(5.4);
        // Severity word in the title again.
        expect(byCve['CVE-2026-9000'].severity).toBe('LOW');

        expect(vulns.every(v => v.source === 'reddit')).toBe(true);
        expect(byCve['CVE-2026-1000'].link).toBe(
            'https://www.reddit.com/r/HackerAlerts/comments/aaa/'
        );
        expect(byCve['CVE-2026-1000'].publishedDate).toBeInstanceOf(Date);
    });

    test('de-dups a CVE across listings, worst severity winning', async () => {
        process.env.REDDIT_FEEDS = `${HACKERALERTS_URL}, ${COMBINED_URL}`;
        const vulns = await fetch();
        const nine = vulns.filter(v => v.cveId === 'CVE-2026-9000');
        const thousand = vulns.filter(v => v.cveId === 'CVE-2026-1000');

        // CVE-2026-9000 appears Low in one listing and Critical in the other.
        expect(nine).toHaveLength(1);
        expect(nine[0].severity).toBe('CRITICAL');

        // CVE-2026-1000 appears in both at the same severity: one row.
        expect(thousand).toHaveLength(1);

        // 1000, 2000, 9000 — one each.
        expect(new Set(vulns.map(v => v.cveId)).size).toBe(vulns.length);
        expect(vulns).toHaveLength(3);
    });

    test('fans out over every configured listing', async () => {
        process.env.REDDIT_FEEDS = `${HACKERALERTS_URL}, ${COMBINED_URL}`;
        await fetch();

        expect(parseURL.mock.calls.map(([url]) => url)).toEqual([HACKERALERTS_URL, COMBINED_URL]);
    });
});

describe('fetch — when a listing fails', () => {
    test('a failing listing yields nothing rather than sinking the others', async () => {
        process.env.REDDIT_FEEDS = `${HACKERALERTS_URL}, ${COMBINED_URL}`;
        parseURL.mockImplementation(url =>
            url === COMBINED_URL
                ? Promise.reject(new Error('429 Too Many Requests'))
                : Promise.resolve(HACKERALERTS)
        );

        const vulns = await fetch();

        // Still get HackerAlerts' three CVE-bearing items; no throw.
        expect(vulns).toHaveLength(3);
    });

    test('every listing failing resolves to an empty array, never a throw', async () => {
        process.env.REDDIT_FEEDS = HACKERALERTS_URL;
        parseURL.mockRejectedValue(new Error('getaddrinfo ENOTFOUND www.reddit.com'));

        await expect(fetch()).resolves.toEqual([]);
    });
});
