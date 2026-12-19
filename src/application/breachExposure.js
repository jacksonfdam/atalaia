import { evaluateAssetMatch } from './assetMatch.js';
import { classifyBreachSeverity } from './classifyBreachSeverity.js';

/**
 * Which piece of collected content reaches which monitored asset.
 *
 * The analogue of exposure.js for the Breach Monitor, and the only place that
 * decides it: the import flow, the collect job and the counts all read through
 * here, so a dashboard number can never disagree with the findings under it.
 *
 * A (content, asset) pair leaves the result only on a proven `no_match`;
 * `match` and `unverified` stay and say which they are. Severity is attached
 * here from the matcher's signal and the source tier, so a finding and the
 * incident it raises always agree.
 *
 * Pure: assets and content come in, proto-findings go out. Persisting them and
 * raising incidents is the use case's job.
 */

/**
 * @typedef {object} ContentItem
 * @property {string} text          The collected text (a page, a dump line set)
 * @property {string} [ref]         Where it came from (a URL)
 * @property {number} [recordCount] How many records the item represents
 * @property {string} [reason]      Optional source-supplied explanation for the match
 * @property {string} [signal]      What kind of sighting this is, e.g. 'ransomware_listing'
 * @property {string} [incidentKey] Folds sightings into one incident across sources;
 *                                  without it an incident is one per asset per source
 * @property {string} [incidentTitle] The incident's title, when the source can name it better
 * @property {number} [investigationId] The dark-web investigation whose results named the asset
 *
 * @typedef {object} ProtoFinding
 * @property {number} assetId
 * @property {string} assetKind
 * @property {string} assetValue
 * @property {string} sourceName
 * @property {string|null} sourceRef
 * @property {'exact'|'fuzzy'} matchKind
 * @property {'match'|'unverified'} verdict
 * @property {string|null} reason
 * @property {string} excerpt         Masked line, safe to store
 * @property {string} evidenceHint    Masked line, safe to render/alert
 * @property {string} rawEvidence     The unmasked line, for encrypted storage only
 * @property {'plaintext'|'hash'|null} secret
 * @property {string} severity
 * @property {string} [signal]
 * @property {string} [incidentKey]
 * @property {string} [incidentTitle]
 */

/**
 * @param {Array<{ id:number, kind:string, value:string, pattern?:string, ownership?:string }>} assets
 *        Enabled monitored assets.
 * @param {ContentItem[]} items
 * @param {{ sourceName: string, sourceTier?: 'premium'|'standard' }} context
 * @returns {ProtoFinding[]}
 */
export function evaluateExposure(assets, items, { sourceName, sourceTier = 'standard' } = {}) {
    const findings = [];

    for (const item of items) {
        for (const asset of assets) {
            const result = evaluateAssetMatch(asset, item.text);
            if (result.verdict === 'no_match') continue;

            const severity = classifyBreachSeverity({
                secret: result.secret,
                assetKind: asset.kind,
                sourceTier,
                recordCount: item.recordCount ?? 1,
                signal: item.signal ?? null,
                ownership: asset.ownership ?? 'owned',
            });

            findings.push({
                assetId: asset.id,
                assetKind: asset.kind,
                assetValue: asset.value,
                sourceName,
                sourceRef: item.ref ?? null,
                matchKind: result.matchKind,
                verdict: result.verdict,
                reason: result.reason ?? item.reason ?? null,
                excerpt: result.evidenceHint,
                evidenceHint: result.evidenceHint,
                rawEvidence: result.excerpt,
                secret: result.secret,
                severity,
                ...(item.signal ? { signal: item.signal } : {}),
                ...(item.incidentKey ? { incidentKey: item.incidentKey } : {}),
                ...(item.incidentTitle ? { incidentTitle: item.incidentTitle } : {}),
                ...(item.discoveredAt ? { discoveredAt: item.discoveredAt } : {}),
                ...(item.investigationId ? { investigationId: item.investigationId } : {}),
            });
        }
    }

    return findings;
}
