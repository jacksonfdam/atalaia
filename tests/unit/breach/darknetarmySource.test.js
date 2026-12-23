/**
 * DarkNetArmy's login carries a CAPTCHA, so with neither credentials nor a
 * stored session the source must say it is unconfigured rather than try a login.
 */
import { jest, describe, test, expect } from '@jest/globals';

jest.unstable_mockModule('#app/infrastructure/breach/breachSourceConfig.js', () => ({
    resolveBrowserCredentials: jest.fn(async () => null),
    resolveStorageState: jest.fn(async () => null),
    resolveBrowserRecipe: jest.fn(async () => null),
}));

const { unconfiguredReason } = await import('#app/infrastructure/breach/sources/darknetarmy.js');

describe('darknetarmy source', () => {
    test('is unconfigured without credentials or a session', async () => {
        expect(await unconfiguredReason()).toBe('No forum credentials or session configured');
    });
});
