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
 *
 * Subdirectories are walked recursively, so a nested layout of dumps is not
 * silently ignored. Each matched item carries the whole file's line count as
 * its recordCount, so a bulk dump nudges severity the same way a single large
 * paste does in the manual-import path — streaming per line must not collapse
 * the dump size to 1.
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

/**
 * Walk a directory tree and return the absolute paths of every regular file,
 * skipping dotfiles and dot-directories. Recursing here (rather than a flat
 * readdir) is what stops a nested dataset layout from being dropped without a
 * trace.
 */
async function collectFiles(dir) {
    const entries = await fsPromises.readdir(dir, { withFileTypes: true }).catch(err => {
        logger.warn({ err, source: NAME, dir }, 'Failed to read local dataset directory');
        return [];
    });

    const files = [];
    for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;

        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...(await collectFiles(full)));
        } else if (entry.isFile()) {
            files.push(full);
        }
    }
    return files;
}

async function streamFile(filePath, fileName, assets, items) {
    const sourceUrl = `local://${fileName}`;
    const isHtml = /\.(html?|xhtml)$/i.test(fileName);
    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    // Buffer only the matches for this file (few), not its lines (potentially
    // millions): bounded memory, while still letting us stamp the dump size.
    const matched = [];
    let recordCount = 0;

    try {
        for await (const line of rl) {
            if (line.trim()) recordCount += 1;

            const normalized = ingest(isHtml ? { sourceUrl, html: line } : { sourceUrl, content: line });
            for (const item of normalized) {
                if (assets.some(asset => evaluateAssetMatch(asset, item.text).verdict !== 'no_match')) {
                    matched.push(item);
                }
            }
        }
    } finally {
        rl.close();
        stream.destroy();
    }

    // The file's total non-empty line count is the dump size. Stamp it on every
    // match so classifyBreachSeverity sees the bulk threshold instead of the
    // per-line recordCount of 1 that ingest returns for a single line.
    for (const item of matched) {
        item.recordCount = recordCount;
        items.push(item);
    }
}

/**
 * Stream every regular file under the configured directory (recursively) line
 * by line and emit normalized ContentItems that match at least one monitored
 * asset. Each item's recordCount is its source file's line count.
 *
 * @param {Array<{ kind: string, value: string }>} assets
 * @returns {Promise<Array<{ text: string, ref: string|null, recordCount: number }>>}
 */
export async function fetch(assets = []) {
    if (!assets || assets.length === 0) return [];

    const reason = await unconfiguredReason();
    if (reason) return [];

    const dir = await resolveDatasetDir();
    const files = await collectFiles(dir);

    const items = [];
    for (const filePath of files) {
        // Keep the subdirectory in the ref so two files of the same name under
        // different folders stay distinct.
        const fileName = path.relative(dir, filePath);
        try {
            await streamFile(filePath, fileName, assets, items);
        } catch (err) {
            logger.warn({ err, source: NAME, file: fileName }, 'Failed to stream local dataset file');
        }
    }

    return items;
}
