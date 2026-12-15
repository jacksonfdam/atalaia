/**
 * The Playwright collector drives a real browser against a local fake forum:
 * it logs in with the operator's credentials, searches each monitored asset,
 * and extracts the result text into the content-item shape the matcher reads.
 * A login that does not actually authenticate (wrong password, or an expired
 * session) must be caught by the logged-in gate, never scraped as empty.
 *
 * Needs a Chromium binary; skips cleanly when one is not installed.
 */
import express from 'express';
import { test, expect, describe, beforeAll, afterAll } from '@jest/globals';
import { chromium } from 'playwright';
import { listening, closeServer } from '../../helpers/server.js';
import { collectFromForum } from '#app/infrastructure/breach/sources/browserCollector.js';

const hasBrowser = await chromium
    .launch({ headless: true })
    .then(b => b.close())
    .then(() => true)
    .catch(() => false);
const describeWithBrowser = hasBrowser ? describe : describe.skip;

/** A tiny forum: /login form → /do-login sets a cookie → /home shows #me; /search needs the cookie. */
function fakeForum() {
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    const loggedIn = req => (req.headers.cookie || '').includes('sid=good');

    app.get('/login', (_req, res) =>
        res.send(`<form method="post" action="/do-login">
            <input name="username"><input name="password" type="password">
            <button type="submit">Go</button></form>`)
    );
    app.post('/do-login', (req, res) => {
        if (req.body.username === 'agent' && req.body.password === 'secret') {
            res.setHeader('Set-Cookie', 'sid=good; Path=/');
            return res.redirect('/home');
        }
        return res.redirect('/login');
    });
    app.get('/home', (req, res) =>
        res.send(loggedIn(req) ? '<div id="me">hello agent</div>' : '<p>please log in</p>')
    );
    app.get('/search', (req, res) =>
        res.send(
            loggedIn(req)
                ? `<div class="result">found: ${req.query.q}:leaked</div>`
                : '<div>login required</div>'
        )
    );
    return app;
}

describeWithBrowser('browserCollector', () => {
    let server;
    let base;
    let recipe;

    beforeAll(async () => {
        server = await listening(fakeForum());
        base = `http://127.0.0.1:${server.address().port}`;
        recipe = {
            loginUrl: `${base}/login`,
            usernameSelector: 'input[name="username"]',
            passwordSelector: 'input[name="password"]',
            submitSelector: 'button[type="submit"]',
            loggedInSelector: '#me',
            searchUrlTemplate: `${base}/search?q={asset}`,
            resultSelector: '.result',
        };
    });

    afterAll(async () => {
        if (server) await closeServer(server);
    });

    const assets = [{ kind: 'DOMAIN', value: 'example.com' }];

    test('logs in and extracts a result per asset', async () => {
        const items = await collectFromForum({
            recipe,
            credentials: { username: 'agent', password: 'secret' },
            assets,
            maxPages: 10,
        });
        expect(items).toHaveLength(1);
        expect(items[0].text).toContain('example.com:leaked');
        expect(items[0].ref).toBe(`${base}/search?q=example.com`);
        expect(items[0].recordCount).toBeGreaterThanOrEqual(1);
    });

    test('wrong password fails the logged-in gate', async () => {
        await expect(
            collectFromForum({
                recipe,
                credentials: { username: 'agent', password: 'WRONG' },
                assets,
                maxPages: 10,
            })
        ).rejects.toThrow(/login/i);
    });

    test('a valid session state skips the password login', async () => {
        const storageState = JSON.stringify({
            cookies: [
                {
                    name: 'sid',
                    value: 'good',
                    domain: '127.0.0.1',
                    path: '/',
                    expires: -1,
                    httpOnly: false,
                    secure: false,
                    sameSite: 'Lax',
                },
            ],
            origins: [],
        });
        const items = await collectFromForum({
            recipe,
            credentials: null,
            storageState,
            assets,
            maxPages: 10,
        });
        expect(items).toHaveLength(1);
        expect(items[0].text).toContain('example.com:leaked');
    });
});
