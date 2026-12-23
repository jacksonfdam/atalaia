/**
 * Login/search recipes for the built-in forum presets.
 *
 * A recipe is the non-secret description of how to drive one forum: where the
 * login form is, which fields to fill, how to tell a logged-in page from a
 * logged-out one, how to build a search URL for a monitored asset, and which
 * container holds the result text.
 *
 * These selectors are **best-effort** against third-party markup that changes
 * without notice (and forum domains move often). A stale selector yields zero
 * items with a logged reason, never a crash — and the operator can always fall
 * back to the generic 'playwright' entry with a recipe of their own, or to the
 * manual paste path. Keep that in mind before trusting a preset blindly.
 */

/** The fields a recipe must carry to be drivable. */
export const REQUIRED_RECIPE_FIELDS = [
    'loginUrl',
    'usernameSelector',
    'passwordSelector',
    'submitSelector',
    'loggedInSelector',
    'searchUrlTemplate',
    'resultSelector',
];

/**
 * A recipe is complete when every required field is a non-empty string and the
 * search template carries the `{asset}` placeholder (without it, every asset
 * would hit the same static URL). Used for the presets and to validate an
 * operator-supplied recipe for the generic entry.
 *
 * @param {object} recipe
 * @returns {boolean}
 */
export function isCompleteRecipe(recipe) {
    if (!recipe || typeof recipe !== 'object') return false;
    for (const field of REQUIRED_RECIPE_FIELDS) {
        if (typeof recipe[field] !== 'string' || recipe[field].length === 0) return false;
    }
    return recipe.searchUrlTemplate.includes('{asset}');
}

/**
 * Best-effort presets. Domains and selectors are representative of each forum's
 * engine (BreachForums → MyBB, XSS.is / Exploit.in → XenForo-style) and are
 * expected to need maintenance.
 */
const RECIPES = {
    // DarkForums — Europol's 2026 assessment names it the successor of
    // BreachForums and the place a company's data is most likely offered now.
    // XenForo-style; surface-web domains move, so verify or override via the
    // generic 'playwright' entry.
    darkforums: {
        loginUrl: 'https://darkforums.st/login/',
        usernameSelector: 'input[name="login"]',
        passwordSelector: 'input[name="password"]',
        submitSelector: 'button[type="submit"]',
        loggedInSelector: 'a[href*="logout"]',
        searchUrlTemplate: 'https://darkforums.st/search/search?q={asset}',
        resultSelector: '.block-row, .contentRow',
    },
    // BreachForums — SEIZED. A seizure notice replaced a revived address in
    // October 2025 and no official source names a current operator, so treat any
    // site using the name as unverified. Kept for an operator who still has
    // authorized access to a revived instance, but DarkForums is the live
    // successor above.
    breachforums: {
        loginUrl: 'https://breachforums.st/member.php?action=login',
        usernameSelector: 'input[name="username"]',
        passwordSelector: 'input[name="password"]',
        submitSelector: 'button[type="submit"], input[type="submit"]',
        loggedInSelector: 'a[href*="action=logout"]',
        searchUrlTemplate: 'https://breachforums.st/search.php?action=do_search&keywords={asset}',
        resultSelector: '.inline_row, #posts',
    },
    xss: {
        loginUrl: 'https://xss.is/login/',
        usernameSelector: 'input[name="login"]',
        passwordSelector: 'input[name="password"]',
        submitSelector: 'button[type="submit"]',
        loggedInSelector: 'a[href*="logout"]',
        searchUrlTemplate: 'https://xss.is/search/search?q={asset}',
        resultSelector: '.block-row, .contentRow',
    },
    exploit: {
        loginUrl: 'https://forum.exploit.in/login/',
        usernameSelector: 'input[name="login"]',
        passwordSelector: 'input[name="password"]',
        submitSelector: 'button[type="submit"]',
        loggedInSelector: 'a[href*="logout"]',
        searchUrlTemplate: 'https://forum.exploit.in/search/?q={asset}',
        resultSelector: '.block-row, .contentRow',
    },
    // Leakforum — MyBB. The .io domain is the live one; leakforum.org is parked.
    leakforum: {
        loginUrl: 'https://leakforum.io/member.php?action=login',
        usernameSelector: 'input[name="username"]',
        passwordSelector: 'input[name="password"]',
        submitSelector: 'input[name="submit"], button[type="submit"]',
        loggedInSelector: 'a[href*="action=logout"]',
        searchUrlTemplate: 'https://leakforum.io/search.php?action=do_search&keywords={asset}',
        resultSelector: '.inline_row, #posts',
    },
    // DarkNetArmy — XenForo behind Cloudflare. The login page carries a CAPTCHA,
    // which Atalaia never solves: store a Playwright session (PUT .../session)
    // after signing in by hand, and the collector replays it.
    darknetarmy: {
        loginUrl: 'https://darknetarmy.st/login/',
        usernameSelector: 'input[name="login"]',
        passwordSelector: 'input[name="password"]',
        submitSelector: 'button[type="submit"]',
        loggedInSelector: 'a[href*="logout"]',
        searchUrlTemplate: 'https://darknetarmy.st/search/search?q={asset}',
        resultSelector: '.block-row, .contentRow',
    },
};

/**
 * The preset recipe for a forum, or null when there is none (e.g. the generic
 * 'playwright' entry, whose recipe comes from the operator).
 * @param {string} name
 * @returns {object|null}
 */
export function getRecipe(name) {
    return RECIPES[String(name).toLowerCase()] ?? null;
}
