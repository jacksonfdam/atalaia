/**
 * The Playwright engine shared by every browser (forum) breach source.
 *
 * Given a recipe, the operator's credentials (or a stored session), and the
 * monitored assets, it drives one authenticated browser session: it logs in (or
 * replays the session), searches each asset, and extracts the result text into
 * the same `{ text, ref, recordCount }` content items the matcher already reads
 * — so a forum source needs no new matcher.
 *
 * Boundaries (see the design doc): operator-authorized access only, no CAPTCHA
 * solving, no anti-bot evasion. A login that does not authenticate fails
 * cleanly; a bot wall or a stale selector yields zero items with a logged
 * reason, never a crash. Navigation is serial and bounded by `maxPages`.
 *
 * In the worker container Chromium is the system package: set
 * PLAYWRIGHT_CHROMIUM_PATH to its path and the launch adds `--no-sandbox`.
 * Locally, Playwright's bundled browser is used.
 */
import { chromium } from 'playwright';
import logger from '../../logger.js';

/** Asset kinds a forum search can be run against. */
const QUERYABLE = new Set(['DOMAIN', 'EMAIL', 'EMAIL_PATTERN']);
const NAV_TIMEOUT_MS = 30000;
// A login confirmation lands fast or not at all; don't wait a full nav timeout
// to decide the credentials failed (and never block past the collect job).
const LOGIN_GATE_TIMEOUT_MS = 15000;

/** Normalise extracted result text into one content item. */
function toItem(text, ref) {
    const clean = String(text).replace(/[ \t]+/g, ' ').trim();
    const lines = clean.split(/\r?\n/).filter(line => line.trim());
    return { text: clean, ref: ref ?? null, recordCount: lines.length || (clean ? 1 : 0) };
}

function launchOptions() {
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
    return {
        headless: true,
        executablePath,
        args: executablePath ? ['--no-sandbox'] : [],
    };
}

/**
 * Collect result pages from one forum.
 *
 * @param {object} params
 * @param {object} params.recipe        login/search recipe (see forumRecipes)
 * @param {{username:string,password:string}|null} [params.credentials]
 * @param {string|null} [params.storageState]  JSON Playwright storageState; when present, login is skipped
 * @param {Array<{kind:string,value:string}>} [params.assets]
 * @param {number} [params.maxPages]     cap on assets searched this run
 * @param {string} [params.label]        source name, for logs/errors
 * @returns {Promise<Array<{text:string,ref:string|null,recordCount:number}>>}
 */
export async function collectFromForum({
    recipe,
    credentials = null,
    storageState = null,
    assets = [],
    maxPages = 20,
    label = 'forum',
} = {}) {
    if (!recipe) return [];
    const targets = assets.filter(asset => QUERYABLE.has(asset.kind)).slice(0, Math.max(0, maxPages));
    if (targets.length === 0) return [];

    if (!storageState && (!credentials?.username || !credentials?.password)) {
        throw new Error(`${label}: no credentials and no session state to authenticate with`);
    }

    const browser = await chromium.launch(launchOptions());
    try {
        const context = await browser.newContext(
            storageState ? { storageState: JSON.parse(storageState) } : {}
        );
        const page = await context.newPage();
        page.setDefaultTimeout(NAV_TIMEOUT_MS);

        if (!storageState) {
            try {
                await page.goto(recipe.loginUrl, { waitUntil: 'domcontentloaded' });
            } catch (err) {
                const dns = /ERR_NAME_NOT_RESOLVED/.test(err.message);
                throw new Error(
                    `${label}: login page unreachable (${dns ? 'domain does not resolve — seized or moved' : err.message.split('\n')[0]})`
                );
            }
            try {
                await page.waitForSelector(recipe.usernameSelector, { timeout: LOGIN_GATE_TIMEOUT_MS });
            } catch {
                throw new Error(
                    `${label}: login form not found (bot wall such as Cloudflare/CAPTCHA, or the forum markup changed) — sign in by hand and store a session instead`
                );
            }
            await page.fill(recipe.usernameSelector, credentials.username);
            await page.fill(recipe.passwordSelector, credentials.password);
            await page.click(recipe.submitSelector);
            try {
                await page.waitForSelector(recipe.loggedInSelector, { timeout: LOGIN_GATE_TIMEOUT_MS });
            } catch {
                throw new Error(`${label}: login gate not satisfied (wrong credentials or a bot wall)`);
            }
        }

        const items = [];
        for (const asset of targets) {
            const url = recipe.searchUrlTemplate.replace('{asset}', encodeURIComponent(asset.value));
            try {
                await page.goto(url, { waitUntil: 'domcontentloaded' });
                const text = await page.$$eval(recipe.resultSelector, nodes =>
                    nodes.map(node => node.innerText || node.textContent || '').join('\n')
                );
                if (text && text.trim()) items.push(toItem(text, url));
            } catch (err) {
                logger.warn({ err, source: label, url }, 'Forum result fetch failed');
            }
        }

        // A replayed session that returned nothing across every asset is most
        // likely expired — a clean, logged outcome rather than a crash.
        if (storageState && items.length === 0) {
            logger.warn({ source: label }, 'Session returned no results — the stored session may be expired');
        }

        await context.close();
        return items;
    } finally {
        await browser.close();
    }
}
