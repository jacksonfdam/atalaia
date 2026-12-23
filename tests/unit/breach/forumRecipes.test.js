/**
 * The three forum presets carry a complete login/search recipe in code; the
 * generic 'playwright' entry gets its recipe from the operator and is validated
 * with the same completeness check.
 */
import { test, expect, describe } from '@jest/globals';
import {
    getRecipe,
    isCompleteRecipe,
    REQUIRED_RECIPE_FIELDS,
} from '#app/infrastructure/breach/sources/forumRecipes.js';

describe('forumRecipes', () => {
    test.each(['breachforums', 'xss', 'exploit', 'darkforums', 'leakforum', 'darknetarmy'])('%s preset is a complete recipe', name => {
        const recipe = getRecipe(name);
        expect(recipe).not.toBeNull();
        for (const field of REQUIRED_RECIPE_FIELDS) {
            expect(typeof recipe[field]).toBe('string');
            expect(recipe[field].length).toBeGreaterThan(0);
        }
        expect(recipe.searchUrlTemplate).toContain('{asset}');
        expect(isCompleteRecipe(recipe)).toBe(true);
    });

    test('leakforum targets leakforum.io (the .org domain is parked)', () => {
        const recipe = getRecipe('leakforum');
        expect(recipe.loginUrl).toContain('leakforum.io');
        expect(recipe.searchUrlTemplate).toContain('leakforum.io');
    });

    test('unknown forum has no preset', () => {
        expect(getRecipe('nope')).toBeNull();
    });

    test('isCompleteRecipe rejects a missing field', () => {
        const base = getRecipe('breachforums');
        const { resultSelector, ...withoutResult } = base;
        expect(isCompleteRecipe(withoutResult)).toBe(false);
    });

    test('isCompleteRecipe rejects a search template without {asset}', () => {
        const broken = { ...getRecipe('breachforums'), searchUrlTemplate: 'https://f/search?q=static' };
        expect(isCompleteRecipe(broken)).toBe(false);
    });
});
