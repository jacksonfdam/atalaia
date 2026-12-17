/**
 * A domain asset is either the operator's own or a third party's (a supplier).
 * The distinction decides severity and whether recon may ever target it.
 */
import { test, expect, describe } from '@jest/globals';
import { AssetOwnership, isValidOwnership } from '#app/domain/enums/AssetKind.js';
import MonitoredAsset from '#app/domain/entities/MonitoredAsset.js';

describe('AssetOwnership', () => {
    test('knows owned and third_party', () => {
        expect(AssetOwnership).toEqual({ OWNED: 'owned', THIRD_PARTY: 'third_party' });
        expect(isValidOwnership('owned')).toBe(true);
        expect(isValidOwnership('third_party')).toBe(true);
    });

    test('rejects anything else', () => {
        expect(isValidOwnership('vendor')).toBe(false);
        expect(isValidOwnership(undefined)).toBe(false);
    });

    test('an asset defaults to owned', () => {
        expect(new MonitoredAsset({ kind: 'DOMAIN', value: 'a.com' }).ownership).toBe('owned');
        expect(new MonitoredAsset({ kind: 'DOMAIN', value: 'a.com', ownership: 'third_party' }).ownership).toBe('third_party');
    });
});
