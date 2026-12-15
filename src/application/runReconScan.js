import { collectableProviders } from '../infrastructure/recon/searchProviderRegistry.js';
import { enabledAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { templatesForScan, stampScanned } from '../infrastructure/recon/dorkTemplateStore.js';
import { getSetting } from '../infrastructure/settings.js';
import { scopeDork } from './reconQuery.js';
import { evaluateDorkResults } from './evaluateDorkResults.js';
import { recordDorkFindings } from './recordDorkFindings.js';
import { AssetKind } from '../domain/enums/AssetKind.js';
import logger from '../infrastructure/logger.js';

/**
 * The active recon scan, mirroring collectBreachData.
 *
 * It walks templates least-recently-scanned first (the budget cursor), scopes
 * each to every monitored domain, and runs the scoped query through each
 * configured provider under allSettled so one provider failing never blocks the
 * others. Results are filtered to the asset's own domain and recorded; new
 * exposures alert.
 *
 * The per-run query budget bounds `templates × assets × providers`. Templates
 * that run are stamped, so the next run resumes on the un-run ones — coverage
 * rotates instead of stranding templates late in the catalog. A template that
 * pins a foreign `site:` is skipped (it cannot be scoped to the operator's
 * domain, and active mode must never query a domain they do not own).
 *
 * @param {{ onProgress?: (p: object) => Promise<void> }} [options]
 * @returns {Promise<{ providers: number, queries: number, findings: number }>}
 */
export async function runReconScan({ onProgress } = {}) {
    const [providers, assetsAll] = await Promise.all([collectableProviders(), enabledAssets()]);
    const assets = assetsAll.filter(a => a.kind === AssetKind.DOMAIN);

    if (assets.length === 0 || providers.length === 0) {
        logger.info({ providers: providers.length, assets: assets.length }, 'Recon scan skipped (nothing to do)');
        return { providers: providers.length, queries: 0, findings: 0 };
    }

    const budget = Number(await getSetting('reconMonitor.maxQueriesPerRun')) || 200;
    const perTemplate = assets.length * providers.length;
    const maxTemplates = Math.max(1, Math.floor(budget / perTemplate));
    const templates = await templatesForScan(maxTemplates);

    const progress = { providers: providers.length, templates: templates.length, done: 0, queries: 0, findings: 0, errors: [] };
    const scanned = [];

    for (const template of templates) {
        for (const asset of assets) {
            const { query, skipped } = scopeDork(template.dork, asset.value);
            if (skipped) continue;

            const results = await Promise.allSettled(
                providers.map(async provider => {
                    const { results: rows } = await provider.search(query, { limit: 10 });
                    progress.queries += 1;
                    const protos = evaluateDorkResults({ asset, template, rows, provider });
                    const rec = await recordDorkFindings(protos);
                    return rec.inserted;
                })
            );

            for (const r of results) {
                if (r.status === 'fulfilled') progress.findings += r.value;
                else {
                    progress.errors.push(String(r.reason?.message ?? r.reason));
                    logger.error({ err: r.reason }, 'A search provider failed during recon scan');
                }
            }
        }
        scanned.push(template.id);
        progress.done += 1;
        if (onProgress) await onProgress({ ...progress });
    }

    await stampScanned(scanned);

    logger.info(
        { providers: progress.providers, queries: progress.queries, findings: progress.findings },
        'Recon scan complete'
    );
    return { providers: progress.providers, queries: progress.queries, findings: progress.findings };
}
