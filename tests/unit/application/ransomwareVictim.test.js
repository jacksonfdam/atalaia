/**
 * A ransomware victim listing, whatever tracker it came from, normalised into one
 * shape, matched against the watchlist, and turned into a content item whose
 * incident key is the same for the same listing on every source.
 */
import { test, expect, describe } from '@jest/globals';
import {
    normalizeVictim,
    victimKey,
    victimMatchesAsset,
    victimToContentItem,
    groupKey,
} from '#app/application/ransomwareVictim.js';

describe('normalizeVictim', () => {
    test('reads ransomware.live field names', () => {
        expect(normalizeVictim({
            post_title: 'ACME Corp', group_name: 'LockBit3', website: 'acme.com',
            post_url: 'http://x.onion/acme', discovered: '2026-12-01 10:00:00',
        })).toEqual({
            group: 'LockBit3', victim: 'ACME Corp', website: 'acme.com',
            postUrl: 'http://x.onion/acme', discoveredAt: '2026-12-01 10:00:00',
        });
    });

    test('reads RansomLook field names', () => {
        const v = normalizeVictim({ group: 'akira', name: 'Beta Ltd', domain: 'beta.io', link: 'http://y.onion', date: '2026-11-30' });
        expect(v).toMatchObject({ group: 'akira', victim: 'Beta Ltd', website: 'beta.io', postUrl: 'http://y.onion', discoveredAt: '2026-11-30' });
    });

    test('a record with no victim or no group is dropped', () => {
        expect(normalizeVictim({ group_name: 'x' })).toBeNull();
        expect(normalizeVictim({ post_title: 'Acme' })).toBeNull();
        expect(normalizeVictim(null)).toBeNull();
    });
});

describe('victimKey', () => {
    test('prefers the registrable host of the website', () => {
        expect(victimKey({ victim: 'Acme', website: 'https://www.Acme.com/x' })).toBe('acme.com');
    });

    test('falls back to the victim name, lower-cased with whitespace collapsed', () => {
        expect(victimKey({ victim: '  ACME   Corp ', website: null })).toBe('acme corp');
    });
});

describe('victimMatchesAsset', () => {
    test('a domain matches its own host and subdomains', () => {
        expect(victimMatchesAsset({ victim: 'x', website: 'shop.acme.com' }, { kind: 'DOMAIN', value: 'acme.com' })).toBe(true);
        expect(victimMatchesAsset({ victim: 'x', website: 'https://acme.com/' }, { kind: 'DOMAIN', value: 'acme.com' })).toBe(true);
    });

    test('a domain does not match a look-alike host', () => {
        expect(victimMatchesAsset({ victim: 'x', website: 'acme.com.evil.io' }, { kind: 'DOMAIN', value: 'acme.com' })).toBe(false);
        expect(victimMatchesAsset({ victim: 'x', website: 'notacme.com' }, { kind: 'DOMAIN', value: 'acme.com' })).toBe(false);
    });

    test('a domain also matches a victim name that is the domain', () => {
        expect(victimMatchesAsset({ victim: 'acme.com', website: null }, { kind: 'DOMAIN', value: 'acme.com' })).toBe(true);
    });

    test('a keyword matches whole words only', () => {
        expect(victimMatchesAsset({ victim: 'ACME Corp', website: null }, { kind: 'KEYWORD', value: 'acme' })).toBe(true);
        expect(victimMatchesAsset({ victim: 'Acmeville Bakery', website: null }, { kind: 'KEYWORD', value: 'Acme' })).toBe(false);
    });

    test('other kinds never match a listing', () => {
        expect(victimMatchesAsset({ victim: 'a@acme.com', website: null }, { kind: 'EMAIL', value: 'a@acme.com' })).toBe(false);
    });
});

describe('groupKey', () => {
    test('ignores case, spaces and punctuation', () => {
        expect(groupKey('LockBit 3.0')).toBe('lockbit30');
        expect(groupKey('the gentlemen')).toBe('thegentlemen');
    });
});

describe('victimToContentItem', () => {
    test('carries the signal, the incident key and a title naming the group', () => {
        const item = victimToContentItem(
            { group: 'LockBit3', victim: 'ACME Corp', website: 'acme.com', postUrl: 'http://x.onion/acme', discoveredAt: null },
            'ransomwarelive'
        );
        expect(item).toMatchObject({
            ref: 'http://x.onion/acme',
            recordCount: 1,
            signal: 'ransomware_listing',
            incidentKey: 'ransomware:lockbit3',
            incidentTitle: 'Ransomware listing of ACME Corp by LockBit3',
        });
        expect(item.text).toContain('ACME Corp');
        expect(item.text).toContain('acme.com');
    });

    test('the item carries when the tracker says the listing appeared', () => {
        const item = victimToContentItem(normalizeVictim({ post_title: 'Acme', group_name: 'Akira', discovered: '2026-12-01 10:00:00' }), 'ransomwarelive');
        expect(item.discoveredAt).toBe('2026-12-01 10:00:00');
    });

    test('the same listing from two trackers has the same incident key', () => {
        const a = victimToContentItem(normalizeVictim({ post_title: 'Acme', group_name: 'Akira', website: 'www.acme.com' }), 'ransomwarelive');
        const b = victimToContentItem(normalizeVictim({ post_title: 'ACME Inc.', group_name: 'AKIRA' }), 'ransomlook');
        expect(a.incidentKey).toBe(b.incidentKey);
    });
});
