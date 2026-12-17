/**
 * Masking the short excerpts shown beside investigation results: what a
 * search engine or a previewed page printed can carry other people's
 * credentials, so they are hidden before anything is stored or shown.
 */
import { test, expect, describe } from '@jest/globals';
import { maskSnippet, SNIPPET_MAX } from '#app/infrastructure/darkweb/snippet.js';

describe('maskSnippet', () => {
    test('keeps only the first character of an email local part', () => {
        expect(maskSnippet('mail john.doe@acme.com now')).toBe('mail j•••@acme.com now');
    });

    test('masks a hash-like hex token', () => {
        expect(maskSnippet(`hash ${'a1'.repeat(20)} end`)).toBe('hash a1•••• end');
    });

    test('masks a long base64-ish token that carries a digit', () => {
        expect(maskSnippet('key QWxhZGRpbjpvcGVuIHNlc2FtZQ9 end')).toBe('key QW•••• end');
    });

    test('leaves a long plain word alone', () => {
        expect(maskSnippet('Supercalifragilisticexpialidocious')).toBe('Supercalifragilisticexpialidocious');
    });

    test('masks password values', () => {
        expect(maskSnippet('login password=hunter2 ok')).toBe('login password=•••• ok');
        expect(maskSnippet('user PASS: hunter2')).toBe('user PASS: ••••');
        expect(maskSnippet('pwd=x9y')).toBe('pwd=••••');
    });

    test('masks the password in a combolist line', () => {
        expect(maskSnippet('john.doe@acme.com:Hunter2024!')).toBe('j•••@acme.com:••••');
        expect(maskSnippet('jane@x.org;qwerty more')).toBe('j•••@x.org;•••• more');
        expect(maskSnippet('jane@x.org|qwerty')).toBe('j•••@x.org|••••');
    });

    test('masks more password keywords and phrasings', () => {
        expect(maskSnippet('passwd=abc')).toBe('passwd=••••');
        expect(maskSnippet('pw: y')).toBe('pw: ••••');
        expect(maskSnippet('password is hunter2')).toBe('password is ••••');
        expect(maskSnippet('cvv 123 and CVC: 456')).toBe('cvv •••• and CVC: ••••');
    });

    test('masks card numbers that pass the Luhn check, keeping the last four', () => {
        expect(maskSnippet('card 4111111111111111 exp')).toBe('card ••••1111 exp');
        expect(maskSnippet('card 4111 1111 1111 1111 exp')).toBe('card ••••1111 exp');
        expect(maskSnippet('order 1234567890123 shipped')).toBe('order 1234567890123 shipped');
    });

    test('leaves onion hosts readable', () => {
        const host = 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion';
        expect(maskSnippet(`mirror ${host}`)).toBe(`mirror ${host}`);
    });

    test('collapses whitespace and cuts long text with an ellipsis', () => {
        expect(maskSnippet('  a \n\t b  ')).toBe('a b');
        const out = maskSnippet('word '.repeat(100));
        expect(out.length).toBeLessThanOrEqual(SNIPPET_MAX);
        expect(out.endsWith('…')).toBe(true);
    });

    test('takes another limit', () => {
        expect(maskSnippet('x'.repeat(50), 10)).toHaveLength(10);
    });

    test('empty input is empty', () => {
        expect(maskSnippet(undefined)).toBe('');
    });
});
