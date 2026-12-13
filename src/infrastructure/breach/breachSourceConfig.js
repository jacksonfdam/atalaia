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

/** Everything the console renders for a source. Never the key. */
export async function describeSource(name) {
    const row = await readRow(name);
    const envLocked = isEnvLocked(name);
    return {
        name,
        hasKey: envLocked || Boolean(row?.api_key_cipher),
        hint: envLocked ? '••••(env)' : (row?.api_key_hint ?? null),
        baseUrl: row?.base_url ?? null,
        envLocked,
        editable: !envLocked,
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
