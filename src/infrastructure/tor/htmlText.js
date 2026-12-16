import * as cheerio from 'cheerio';

/**
 * Reduce a fetched page to text, removing everything that is not text first.
 *
 * Onion pages are untrusted in every sense. Before anything reads one, media
 * and active content go: images, video, audio, SVG, frames, objects, embeds,
 * scripts and styles, and any attribute carrying a `data:` URI. Only what is
 * left is turned into text. Nothing here is ever written to disk.
 */

const STRIP = 'img, picture, script, style, noscript, video, audio, source, track, iframe, frame, frameset, object, embed, svg, canvas, link, meta, template';
const BLOCKS = 'p, div, li, tr, td, th, br, h1, h2, h3, h4, h5, h6, section, article, header, footer, pre, blockquote, dd, dt';

function load(html) {
    const $ = cheerio.load(String(html ?? ''));
    $(STRIP).remove();
    $('*').each((_, el) => {
        for (const [name, value] of Object.entries(el.attribs ?? {})) {
            if (/^\s*data:/i.test(value) || /^on/i.test(name)) $(el).removeAttr(name);
        }
    });
    return $;
}

/**
 * @param {string} html
 * @returns {{ title: string, text: string }}
 */
export function htmlToText(html) {
    const $ = load(html);
    const title = $('title').first().text().replace(/\s+/g, ' ').trim();
    $('title').remove();
    $(BLOCKS).each((_, el) => { $(el).append(' '); });
    const text = $.root().text().replace(/\s+/g, ' ').trim();
    return { title, text };
}

/**
 * The same page as sanitized markup, for extracting result links. Never stored.
 * @param {string} html
 * @returns {string}
 */
export function sanitizeHtml(html) {
    return load(html).html();
}
