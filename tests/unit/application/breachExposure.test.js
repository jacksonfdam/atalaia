import { describe, test, expect } from '@jest/globals';

const { evaluateExposure } = await import('#app/application/breachExposure.js');

/**
 * The single place deciding which content reaches which asset. Drops only proven
 * no-matches; attaches severity so a finding and its incident never disagree.
 */

const assets = [
    { id: 1, kind: 'EMAIL_PATTERN', value: '*@acme.com' },
    { id: 2, kind: 'KEYWORD', value: 'project-atlas' },
    { id: 3, kind: 'DOMAIN', value: 'other.com' },
];

describe('evaluateExposure', () => {
    test('keeps matches and attaches severity; drops no-matches', () => {
        const items = [{ text: 'ceo@acme.com:hunter2\nabout project-atlas', ref: 'https://paste.example/x' }];
        const findings = evaluateExposure(assets, items, { sourceName: 'manual' });

        // acme.com credential + project-atlas mention; other.com not present.
        expect(findings).toHaveLength(2);
        const byAsset = Object.fromEntries(findings.map(f => [f.assetId, f]));

        expect(byAsset[1].secret).toBe('plaintext');
        expect(byAsset[1].severity).toBe('CRITICAL');
        expect(byAsset[1].evidenceHint).not.toContain('hunter2');
        expect(byAsset[1].rawEvidence).toContain('hunter2'); // encrypted by the store, never logged

        expect(byAsset[2].severity).toBe('LOW');
        expect(findings.some(f => f.assetId === 3)).toBe(false);
    });

    test('a premium source raises a bare mention', () => {
        const items = [{ text: 'seen project-atlas in channel' }];
        const [finding] = evaluateExposure(assets, items, { sourceName: 'spycloud', sourceTier: 'premium' });
        expect(finding.severity).toBe('MEDIUM');
    });

    test('nothing in, nothing out', () => {
        expect(evaluateExposure(assets, [{ text: 'totally unrelated' }], { sourceName: 'manual' })).toHaveLength(0);
    });
});

describe('evaluateExposure with a ransomware listing', () => {
    test('passes the signal and the asset ownership to the severity rule', () => {
        const item = { text: 'ACME Corp supplier.com listed by Akira', signal: 'ransomware_listing', incidentKey: 'ransomware:akira' };
        const [owned] = evaluateExposure([{ id: 1, kind: 'DOMAIN', value: 'supplier.com', ownership: 'owned' }], [item], { sourceName: 'ransomlook' });
        const [third] = evaluateExposure([{ id: 1, kind: 'DOMAIN', value: 'supplier.com', ownership: 'third_party' }], [item], { sourceName: 'ransomlook' });
        expect(owned.severity).toBe('CRITICAL');
        expect(third.severity).toBe('HIGH');
    });
});

describe('listing dates', () => {
    test('a discoveredAt on the item reaches the finding', () => {
        const asset = { id: 1, kind: 'DOMAIN', value: 'acme.com', enabled: true };
        const [finding] = evaluateExposure([asset], [{ text: 'acme.com listed by Akira', signal: 'ransomware_listing', incidentKey: 'ransomware:akira', discoveredAt: '2026-12-01' }], { sourceName: 'ransomwarelive' });
        expect(finding.discoveredAt).toBe('2026-12-01');
    });
});
