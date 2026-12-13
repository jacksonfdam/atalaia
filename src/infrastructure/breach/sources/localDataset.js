import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { ingest } from './manualImport.js';
import { resolveSourceKey } from '../breachSourceConfig.js';
import { getSetting } from '../../settings.js';
import { evaluateAssetMatch } from '../../../application/assetMatch.js';
import logger from '../../logger.js';

/**
 * Local dataset connector — free, offline.
 *
 * Lets an operator point Atalaia at a directory of breach dumps they lawfully
 * hold on disk. Files are streamed line by line (never loaded whole into
 * memory), normalized with the manual-import helper, and filtered against the
 * monitored assets. File contents are never logged.
 */

const NAME = 'localdataset';

async function resolveDatasetDir() {
    const envDir = process.env.BREACH_LOCAL_DATASET_DIR?.trim();
    if (envDir) return envDir;

    const settingDir = String((await getSetting('breachMonitor.localDatasetDir')) ?? '').trim();
    if (settingDir) return settingDir;

    const { baseUrl } = await resolveSourceKey(NAME);
    return baseUrl?.trim() || null;
}

export async function unconfiguredReason() {
    const dir = await resolveDatasetDir();
    if (!dir) {
        return 'No local dataset directory configured (set BREACH_LOCAL_DATASET_DIR)';
    }

    const stat = await fsPromises.stat(dir).catch(() => null);
    if (!stat || !stat.isDirectory()) {
        return 'Local dataset directory does not exist or is not a directory';
    }

    return null;
}

async function streamFile(filePath, fileName, assets, items) {
    const sourceUrl = `local://${fileName}`;
    const isHtml = /\.(html?|xhtml)$/i.test(fileName);
    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    try {
        for await (const line of rl) {
            const normalized = ingest(isHtml ? { sourceUrl, html: line } : { sourceUrl, content: line });
            for (const item of normalized) {
                if (assets.some(asset => evaluateAssetMatch(asset, item.text).verdict !== 'no_match')) {
                    items.push(item);
                }
            }
        }
    } finally {
        rl.close();
        stream.destroy();
    }
}

/**
 * Stream each regular file in the configured directory line by line and emit
 * normalized ContentItems that match at least one monitored asset.
 *
 * @param {Array<{ kind: string, value: string }>} assets
 * @returns {Promise<Array<{ text: string, ref: string|null, recordCount: number }>>}
 */
export async function fetch(assets = []) {
    if (!assets || assets.length === 0) return [];

    const reason = await unconfiguredReason();
    if (reason) return [];

    const dir = await resolveDatasetDir();
    const entries = await fsPromises.readdir(dir, { withFileTypes: true }).catch(err => {
        logger.warn({ err, source: NAME }, 'Failed to read local dataset directory');
        return [];
    });

    const items = [];
    for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;

        const filePath = path.join(dir, entry.name);
        try {
            await streamFile(filePath, entry.name, assets, items);
        } catch (err) {
            logger.warn({ err, source: NAME, file: entry.name }, 'Failed to stream local dataset file');
        }
    }

    return items;
}
