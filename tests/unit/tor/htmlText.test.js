/**
 * Onion pages are reduced to text before anything else sees them: media,
 * scripts, styles, embeds and data: URIs go first.
 */
import { test, expect, describe } from '@jest/globals';
import { htmlToText, sanitizeHtml } from '#app/infrastructure/tor/htmlText.js';

describe('htmlToText', () => {
    test('keeps the title and the visible text only', () => {
        expect(htmlToText('<title>T</title><img src="data:image/png;base64,AAAA"><script>x</script><p>Hello</p>')).toEqual({ title: 'T', text: 'Hello' });
    });

    test('drops every media and embed element, and styles', () => {
        const html = '<style>p{}</style><video>v</video><audio>a</audio><source src=x><iframe>i</iframe><object>o</object><embed src=x><svg><text>s</text></svg><p>kept</p>';
        expect(htmlToText(html).text).toBe('kept');
    });

    test('collapses whitespace and separates blocks', () => {
        expect(htmlToText('<div>one</div><div>two\n\n   three</div>').text).toBe('one two three');
    });

    test('an empty or broken document is empty text', () => {
        expect(htmlToText('')).toEqual({ title: '', text: '' });
        expect(htmlToText(null)).toEqual({ title: '', text: '' });
    });
});

describe('sanitizeHtml', () => {
    test('removes media elements and data: attributes but keeps links', () => {
        const out = sanitizeHtml('<a href="http://x.onion/r">r</a><img src="a.png"><a href="data:text/html,evil">d</a><script>1</script>');
        expect(out).toContain('href="http://x.onion/r"');
        expect(out).not.toMatch(/<img|<script|data:/);
    });
});
