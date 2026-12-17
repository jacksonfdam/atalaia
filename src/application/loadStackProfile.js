import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { listRepositories, getAllUniqueDependencies } from '../infrastructure/cache/repositoryStore.js';
import { stackTokens } from './reconStackRelevance.js';
import logger from '../infrastructure/logger.js';

const TECH_CONFIG_PATH = path.resolve('config/technologies.json');

/**
 * What the operator ships, as comparable tokens.
 *
 * Same order of trust as the vulnerability filter: the imported repositories
 * first (their languages, topics, ecosystems and dependency names), then the
 * static config/technologies.json, then nothing. With nothing to go on the
 * profile is `filtered: false` and every dork stays relevant — an empty stack
 * must not read as "uses nothing" and silently empty the checklist.
 *
 * @returns {Promise<{ filtered: boolean, source: 'repositories'|'config'|'none',
 *                     repositories: number, tokens: Set<string> }>}
 */
export async function loadStackProfile() {
    try {
        const repositories = (await listRepositories()).filter(r => r.enabled !== false);
        if (repositories.length > 0) {
            const dependencies = await getAllUniqueDependencies();
            const signals = [];
            for (const repo of repositories) {
                if (repo.primary_language) signals.push(repo.primary_language);
                // jsonb: already parsed.
                signals.push(...Object.keys(repo.languages ?? {}), ...(repo.topics ?? []));
            }
            for (const dep of dependencies) signals.push(dep.ecosystem, dep.name);

            return { filtered: true, source: 'repositories', repositories: repositories.length, tokens: stackTokens(signals) };
        }
    } catch (err) {
        logger.warn({ err }, 'Could not read the repository stack for recon relevance');
    }

    try {
        const { filters } = JSON.parse(await readFile(TECH_CONFIG_PATH, 'utf-8'));
        if (Array.isArray(filters) && filters.length > 0) {
            return { filtered: true, source: 'config', repositories: 0, tokens: stackTokens(filters) };
        }
    } catch {
        // No static list either: fall through to unfiltered.
    }

    return { filtered: false, source: 'none', repositories: 0, tokens: new Set() };
}
