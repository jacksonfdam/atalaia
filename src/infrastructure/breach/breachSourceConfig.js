import { query, queryOne } from '../db/pool.js';
import { encrypt, decrypt, maskSecret, canEncrypt } from '../crypto.js';
import logger from '../logger.js';

/**
 * Per-vendor API credentials for breach sources (SpyCloud, Recorded Future,
 * Flashpoint, Intel 471). Same discipline as llm_config: the key is encrypted at
 * rest and never leaves through the API — callers get `hasKey` and a masked
 * `hint` only.
 *
 * Precedence matches the rest of Atalaia: an env var (`<NAME>_API_KEY`) pins the
 * key and makes the console field read-only; otherwise the stored row is used.
 */

/** The env var that pins a source's key, e.g. SPYCLOUD_API_KEY. */
export function envKeyFor(name) {
    return `${String(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
}

/** Whether the environment is pinning this source's key. */
export function isEnvLocked(name) {
    return Boolean(process.env[envKeyFor(name)]);
}

/**
 * The env vars that pin a browser source's forum credentials, e.g.
 * BREACHFORUMS_FORUM_USER / BREACHFORUMS_FORUM_PASSWORD.
 */
export function envCredsFor(name) {
    const base = String(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    return { userVar: `${base}_FORUM_USER`, passVar: `${base}_FORUM_PASSWORD` };
}

/** Whether the environment is pinning this source's credentials (both vars set). */
export function isCredsEnvLocked(name) {
    const { userVar, passVar } = envCredsFor(name);
    return Boolean(process.env[userVar] && process.env[passVar]);
}

async function readRow(name) {
    try {
        return await queryOne('SELECT * FROM breach_source_config WHERE name = @name', { name });
    } catch (err) {
        logger.warn({ err, source: name }, 'Failed to read breach source config');
        return null;
    }
}

/**
 * The effective key + base URL for a source. Internal — only a connector calls
 * this. Returns `{ apiKey: null }` when nothing is configured; `apiKey` is null
 * (with a reason logged) when a stored key cannot be decrypted.
 *
 * @param {string} name
 * @returns {Promise<{ apiKey: string|null, baseUrl: string|null }>}
 */
export async function resolveSourceKey(name) {
    const envKey = process.env[envKeyFor(name)];
    if (envKey) return { apiKey: envKey, baseUrl: null };

    const row = await readRow(name);
    if (!row?.api_key_cipher) return { apiKey: null, baseUrl: row?.base_url ?? null };

    try {
        return { apiKey: decrypt(row.api_key_cipher), baseUrl: row.base_url ?? null };
    } catch (err) {
        logger.error({ err, source: name }, 'Failed to decrypt breach source key');
        return { apiKey: null, baseUrl: row.base_url ?? null };
    }
}

/** Everything the console renders for a source. Never the key or credentials. */
export async function describeSource(name) {
    const row = await readRow(name);
    const envLocked = isEnvLocked(name);
    const credsEnvLocked = isCredsEnvLocked(name);
    return {
        name,
        hasKey: envLocked || Boolean(row?.api_key_cipher),
        hint: envLocked || credsEnvLocked ? '••••(env)' : (row?.api_key_hint ?? null),
        baseUrl: row?.base_url ?? null,
        envLocked,
        editable: !envLocked,
        // Browser (Playwright) sources — credentials live in api_key_cipher as an
        // encrypted JSON blob; the recipe and session state in their own columns.
        hasCredentials: credsEnvLocked || Boolean(row?.api_key_cipher),
        credsEnvLocked,
        hasRecipe: Boolean(row?.config_json),
        hasSession: Boolean(row?.storage_state_cipher),
        // Non-secret per-source settings (e.g. the Reddit source's subreddit
        // list). Stored in config_json alongside the browser recipe; returned
        // parsed (jsonb).
        settings: row?.config_json ?? null,
        updatedAt: row?.updated_at ?? null,
        updatedBy: row?.updated_by ?? null,
    };
}

/**
 * Store (or clear) a source's API key and base URL.
 *
 * @param {string} name
 * @param {{ apiKey?: string, baseUrl?: string }} input
 *        apiKey: omit to keep, empty string to clear.
 * @param {string} [changedBy]
 * @throws {Error} when the environment pins this key, or no encryption key is set
 */
export async function saveSourceConfig(name, input, changedBy) {
    if (isEnvLocked(name)) {
        throw new Error(`${envKeyFor(name)} pins this key in the environment`);
    }

    const current = await readRow(name);
    let cipher = current?.api_key_cipher ?? null;
    let hint = current?.api_key_hint ?? null;

    if (input.apiKey !== undefined) {
        if (input.apiKey) {
            if (!canEncrypt()) {
                throw new Error(
                    'Cannot store the key: set TOKEN_ENCRYPTION_KEY (or API_KEY) so it can be encrypted at rest'
                );
            }
            cipher = encrypt(input.apiKey);
            hint = maskSecret(input.apiKey);
        } else {
            cipher = null;
            hint = null;
        }
    }

    await query(
        `INSERT INTO breach_source_config (name, api_key_cipher, api_key_hint, base_url, updated_at, updated_by)
         VALUES (@name, @cipher, @hint, @baseUrl, now(), @changedBy)
         ON CONFLICT (name) DO UPDATE SET
            api_key_cipher = excluded.api_key_cipher,
            api_key_hint = excluded.api_key_hint,
            base_url = excluded.base_url,
            updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`,
        {
            name,
            cipher,
            hint,
            baseUrl: input.baseUrl !== undefined ? input.baseUrl || null : (current?.base_url ?? null),
            changedBy: changedBy ?? null,
        }
    );

    logger.info({ source: name, changedBy }, 'Breach source config saved');
    return describeSource(name);
}

/**
 * Store (or clear) a browser source's forum credentials. The username+password
 * are encrypted together as one JSON blob in api_key_cipher; the hint is the
 * masked username. Pass empty username/password to clear.
 *
 * @param {string} name
 * @param {{ username?: string, password?: string }} creds
 * @param {string} [changedBy]
 * @throws {Error} when the environment pins these credentials, or no encryption key is set
 */
export async function saveBrowserCredentials(name, { username, password } = {}, changedBy) {
    if (isCredsEnvLocked(name)) {
        const { userVar, passVar } = envCredsFor(name);
        throw new Error(`${userVar}/${passVar} pin these credentials in the environment`);
    }

    let cipher = null;
    let hint = null;
    if (username && password) {
        if (!canEncrypt()) {
            throw new Error(
                'Cannot store credentials: set TOKEN_ENCRYPTION_KEY (or API_KEY) so they can be encrypted at rest'
            );
        }
        cipher = encrypt(JSON.stringify({ username, password }));
        hint = maskSecret(username);
    }

    await query(
        `INSERT INTO breach_source_config (name, api_key_cipher, api_key_hint, updated_at, updated_by)
         VALUES (@name, @cipher, @hint, now(), @changedBy)
         ON CONFLICT (name) DO UPDATE SET
            api_key_cipher = excluded.api_key_cipher,
            api_key_hint = excluded.api_key_hint,
            updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`,
        { name, cipher, hint, changedBy: changedBy ?? null }
    );

    logger.info({ source: name, changedBy }, 'Breach source credentials saved');
    return describeSource(name);
}

/**
 * The effective forum credentials for a browser source. Connector-only. Env
 * vars win; else the stored blob is decrypted. Null when absent or undecryptable
 * (reason logged), or when the stored blob is not a credential pair.
 *
 * @param {string} name
 * @returns {Promise<{ username: string, password: string }|null>}
 */
export async function resolveBrowserCredentials(name) {
    const { userVar, passVar } = envCredsFor(name);
    if (process.env[userVar] && process.env[passVar]) {
        return { username: process.env[userVar], password: process.env[passVar] };
    }

    const row = await readRow(name);
    if (!row?.api_key_cipher) return null;

    try {
        const parsed = JSON.parse(decrypt(row.api_key_cipher));
        if (!parsed || typeof parsed.username !== 'string' || typeof parsed.password !== 'string') return null;
        return { username: parsed.username, password: parsed.password };
    } catch (err) {
        logger.error({ err, source: name }, 'Failed to decrypt breach source credentials');
        return null;
    }
}

/**
 * Store (or clear) a browser source's non-secret login/search recipe.
 * @param {string} name @param {object|null} recipe @param {string} [changedBy]
 */
export async function saveBrowserRecipe(name, recipe, changedBy) {
    await query(
        `INSERT INTO breach_source_config (name, config_json, updated_at, updated_by)
         VALUES (@name, @recipe::jsonb, now(), @changedBy)
         ON CONFLICT (name) DO UPDATE SET
            config_json = excluded.config_json,
            updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`,
        { name, recipe: recipe == null ? null : JSON.stringify(recipe), changedBy: changedBy ?? null }
    );
    return describeSource(name);
}

/** The stored recipe, or null. Returned parsed (jsonb). */
export async function resolveBrowserRecipe(name) {
    const row = await readRow(name);
    return row?.config_json ?? null;
}

/**
 * Store (or clear) an open source's non-secret settings object (e.g. the Reddit
 * source's subreddit list). Shares the config_json column with the browser
 * recipe — a given source uses one or the other, never both. Pass null to clear.
 *
 * @param {string} name @param {object|null} settings @param {string} [changedBy]
 */
export async function saveSourceSettings(name, settings, changedBy) {
    await query(
        `INSERT INTO breach_source_config (name, config_json, updated_at, updated_by)
         VALUES (@name, @settings::jsonb, now(), @changedBy)
         ON CONFLICT (name) DO UPDATE SET
            config_json = excluded.config_json,
            updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`,
        { name, settings: settings == null ? null : JSON.stringify(settings), changedBy: changedBy ?? null }
    );
    logger.info({ source: name, changedBy }, 'Breach source settings saved');
    return describeSource(name);
}

/** The stored settings object, or null. Returned parsed (jsonb). */
export async function resolveSourceSettings(name) {
    const row = await readRow(name);
    return row?.config_json ?? null;
}

/**
 * Store (or clear) a browser source's Playwright session state (cookies),
 * encrypted at rest. Pass a falsy value to clear.
 * @param {string} name @param {string|null} state @param {string} [changedBy]
 */
export async function saveStorageState(name, state, changedBy) {
    let cipher = null;
    if (state) {
        if (!canEncrypt()) {
            throw new Error(
                'Cannot store the session: set TOKEN_ENCRYPTION_KEY (or API_KEY) so it can be encrypted at rest'
            );
        }
        cipher = encrypt(String(state));
    }

    await query(
        `INSERT INTO breach_source_config (name, storage_state_cipher, updated_at, updated_by)
         VALUES (@name, @cipher, now(), @changedBy)
         ON CONFLICT (name) DO UPDATE SET
            storage_state_cipher = excluded.storage_state_cipher,
            updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`,
        { name, cipher, changedBy: changedBy ?? null }
    );
    return describeSource(name);
}

/** The stored session state string, or null (undecryptable logged and null). */
export async function resolveStorageState(name) {
    const row = await readRow(name);
    if (!row?.storage_state_cipher) return null;
    try {
        return decrypt(row.storage_state_cipher);
    } catch (err) {
        logger.error({ err, source: name }, 'Failed to decrypt breach source session state');
        return null;
    }
}
