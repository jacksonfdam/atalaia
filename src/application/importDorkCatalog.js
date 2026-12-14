import { loadSeed } from '../infrastructure/recon/dorkCatalog.js';
import { upsertTemplate, listTemplates } from '../infrastructure/recon/dorkTemplateStore.js';
import logger from '../infrastructure/logger.js';

/**
 * Load (or refresh) the bundled dork catalog into dork_templates.
 *
 * Idempotent: every entry is upserted by (source, external_id), so a re-run
 * updates in place and never duplicates, and never flips an operator-disabled
 * template back on (the store's conflict path leaves `enabled` alone).
 *
 * @returns {Promise<{ imported: number, total: number }>}
 */
export async function importDorkCatalog() {
    const seed = loadSeed();
    for (const entry of seed) {
        await upsertTemplate(entry);
    }
    const total = (await listTemplates()).length;
    logger.info({ imported: seed.length, total }, 'Dork catalog imported');
    return { imported: seed.length, total };
}
