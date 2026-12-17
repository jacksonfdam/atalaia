import { findAssetAnyState, createAsset } from '../infrastructure/breach/monitoredAssetStore.js';
import { AssetKind } from '../domain/enums/AssetKind.js';
import logger from '../infrastructure/logger.js';

/**
 * Tie a public breach disclosure to the stack.
 *
 * A disclosure names a breached service. It matters here when that service is
 * something the operator ships with: a package, image or topic in the imported
 * repositories. The match is whole-name equality against the stack tokens (see
 * reconStackRelevance.js), never a substring, so a breach at "Docker" is not read
 * out of "dockerode".
 *
 * Findings and incidents hang off a monitored asset, so a stack hit becomes a
 * TECHNOLOGY asset labelled as coming from the stack, and everything downstream
 * (matching, severity, incidents, alerts) works unchanged. An asset the operator
 * removed or switched off is left as they left it.
 */

/**
 * The first of the item's names that is in the stack, or null.
 * @param {{ candidates?: string[] }} item
 * @param {{ filtered: boolean, tokens: Set<string> }} profile
 * @returns {string|null}
 */
export function technologyOf(item, profile) {
    if (!profile?.filtered || !Array.isArray(item?.candidates)) return null;
    return item.candidates.find(name => profile.tokens.has(name)) ?? null;
}

/**
 * The TECHNOLOGY assets the items call for that are not already being watched,
 * creating the ones that never existed.
 *
 * @param {Array<{ candidates?: string[] }>} items
 * @param {{ filtered: boolean, tokens: Set<string> }} profile
 * @returns {Promise<Array<object>>} assets to add to this run's asset list
 */
export async function stackTechnologyAssets(items, profile) {
    const wanted = new Set(items.map(item => technologyOf(item, profile)).filter(Boolean));
    const created = [];
    for (const value of wanted) {
        try {
            const existing = await findAssetAnyState(AssetKind.TECHNOLOGY, value);
            if (existing) continue; // live ones are already in the run; removed ones stay removed
            created.push(await createAsset({ kind: AssetKind.TECHNOLOGY, value, label: 'From your stack' }));
        } catch (err) {
            logger.warn({ err, value }, 'Could not add a stack technology asset');
        }
    }
    return created;
}
