import { collectableProviders } from '../infrastructure/recon/searchProviderRegistry.js';
import { enabledAssets, reconTermAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { listTemplates } from '../infrastructure/recon/dorkTemplateStore.js';
import { loadCursor, stampUnits } from '../infrastructure/recon/dorkScanCursor.js';
import { getSetting } from '../infrastructure/settings.js';
import { buildQuery } from './reconQuery.js';
import { partitionByStack } from './reconStackRelevance.js';
import { loadStackProfile } from './loadStackProfile.js';
import { planReconWork, cursorKey } from './planReconWork.js';
import { evaluateDorkResults } from './evaluateDorkResults.js';
import { recordDorkFindings } from './recordDorkFindings.js';
import { startRun, finishRun } from '../infrastructure/recon/reconRunStore.js';
import { AssetKind, AssetOwnership } from '../domain/enums/AssetKind.js';
import logger from '../infrastructure/logger.js';

/**
 * The active recon scan, mirroring collectBreachData.
 *
 * It plans work units (see planReconWork): every domain template against every
 * monitored domain, leak-site term templates against every opted-in term, and
 * own-domain term templates against every (domain, term) pair. Units run least-
 * recently-scanned first within the per-run query budget, and every unit taken is
 * stamped — run or skipped — so coverage rotates across runs instead of
 * stranding units late in the list.
 *
 * Each unit's query runs through every configured provider under allSettled, so
 * one provider failing never blocks the others. Results are filtered to where the
 * query was aimed (the domain, or the pinned leak site) and recorded; new
 * exposures alert.
 *
 * A domain template that pins a foreign `site:` is skipped (active mode never
 * queries a domain the operator does not own). A term template may pin only a
 * listed leak site, and only ever carries the operator's own opted-in terms.
 *
 * @param {{ onProgress?: (p: object) => Promise<void> }} [options]
 * @returns {Promise<{ providers: number, queries: number, findings: number }>}
 */
export async function runReconScan({ onProgress } = {}) {
    const [providers, assetsAll, terms] = await Promise.all([
        collectableProviders(),
        enabledAssets(),
        reconTermAssets(),
    ]);
    // Only the operator's own domains: a third-party domain is watched by the
    // breach sources but is never a recon target.
    const domains = assetsAll.filter(a => a.kind === AssetKind.DOMAIN && a.ownership === AssetOwnership.OWNED);

    if (domains.length + terms.length === 0 || providers.length === 0) {
        logger.info(
            { providers: providers.length, domains: domains.length, terms: terms.length },
            'Recon scan skipped (nothing to do)'
        );
        return { providers: providers.length, queries: 0, findings: 0 };
    }

    const budget = Number(await getSetting('reconMonitor.maxQueriesPerRun')) || 200;
    const [enabledTemplates, stamped, profile] = await Promise.all([
        listTemplates({ enabledOnly: true }),
        loadCursor(),
        loadStackProfile(),
    ]);
    // A query is a budgeted, billed call: spend none on technology the operator does not run.
    const { relevant: templates, omitted } = partitionByStack(enabledTemplates, profile);
    if (omitted.length > 0) logger.info({ omitted: omitted.length }, 'Recon scan skipped dorks outside the stack');
    const cursor = new Map(stamped.map(s => [cursorKey(s.templateId, s.assetId, s.domainAssetId), s.lastScannedAt]));
    const units = planReconWork({ templates, domains, terms, cursor, providers: providers.length, budget });

    const progress = { providers: providers.length, units: units.length, done: 0, queries: 0, findings: 0, errors: [] };

    // Recorded, so "new since the last scan" has a scan to point at.
    const run = await startRun('dork');
    try {
        for (const unit of units) {
            const domain = unit.domain?.value ?? (unit.template.target === 'term' ? undefined : unit.asset.value);
            const { query, skipped, pinnedHost } = buildQuery(unit.template, { domain, term: unit.asset.value });

            if (!skipped) {
                const results = await Promise.allSettled(
                    providers.map(async provider => {
                        const { results: rows } = await provider.search(query, { limit: 10 });
                        progress.queries += 1;
                        const protos = evaluateDorkResults({
                            asset: unit.asset,
                            template: unit.template,
                            rows,
                            provider,
                            domain: unit.domain?.value,
                            pinnedHost,
                        });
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

            progress.done += 1;
            if (onProgress) await onProgress({ ...progress });
        }

        await stampUnits(
            units.map(u => ({ templateId: u.template.id, assetId: u.asset.id, domainAssetId: u.domain?.id ?? null }))
        );
    } catch (err) {
        await finishRun(run.id, { status: 'failed', summary: { queries: progress.queries, findings: progress.findings }, error: err.message });
        throw err;
    }

    const status = progress.errors.length === 0 ? 'ok' : progress.queries > 0 ? 'partial' : 'failed';
    await finishRun(run.id, {
        status,
        summary: { units: units.length, queries: progress.queries, findings: progress.findings, errors: progress.errors.length },
        error: progress.errors.length ? progress.errors.slice(0, 5).join('; ') : null,
    });

    logger.info(
        { providers: progress.providers, units: units.length, queries: progress.queries, findings: progress.findings },
        'Recon scan complete'
    );
    return { providers: progress.providers, queries: progress.queries, findings: progress.findings };
}
