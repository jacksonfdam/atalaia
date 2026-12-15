/**
 * The shared body of every browser (forum) breach source. A forum source is
 * nothing but a name plus a recipe: the three presets carry their recipe in
 * code, the generic 'playwright' entry gets its recipe from the operator, and
 * all four authenticate and scrape the same way. This keeps that one behaviour
 * in one place.
 */
import { getRecipe, isCompleteRecipe } from './forumRecipes.js';
import {
    resolveBrowserCredentials,
    resolveBrowserRecipe,
    resolveStorageState,
} from '../breachSourceConfig.js';
import { collectFromForum } from './browserCollector.js';

/** How many assets a single run may search. */
const MAX_PAGES = Number(process.env.BREACH_BROWSER_MAX_PAGES) || 20;

/**
 * Build the `{ unconfiguredReason, fetch }` pair for one forum source.
 * @param {string} name registry name (a preset's, or 'playwright')
 */
export function createForumSource(name) {
    // A preset recipe wins; otherwise the operator-supplied one (generic entry).
    const resolveRecipe = async () => getRecipe(name) || (await resolveBrowserRecipe(name));

    return {
        async unconfiguredReason() {
            const creds = await resolveBrowserCredentials(name);
            const storageState = await resolveStorageState(name);
            if (!creds && !storageState) return 'No forum credentials or session configured';
            if (!isCompleteRecipe(await resolveRecipe())) return 'No complete login/search recipe configured';
            return null;
        },

        async fetch(assets) {
            const [credentials, recipe, storageState] = await Promise.all([
                resolveBrowserCredentials(name),
                resolveRecipe(),
                resolveStorageState(name),
            ]);
            if (!isCompleteRecipe(recipe)) return [];
            if (!credentials && !storageState) return [];
            return collectFromForum({
                recipe,
                credentials,
                storageState,
                assets,
                maxPages: MAX_PAGES,
                label: name,
            });
        },
    };
}
