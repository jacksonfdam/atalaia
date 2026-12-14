import { describe, test, expect } from '@jest/globals';

const DorkFinding = (await import('#app/domain/entities/DorkFinding.js')).default;

describe('DorkFinding entity', () => {
    test('normalizes severity and status and reports a verified verdict', () => {
        const f = new DorkFinding({
            assetId: 1,
            assetValue: 'ex.com',
            templateId: 2,
            provider: 'serpapi',
            url: 'https://ex.com/.env',
            severity: 'high',
            status: 'open',
            verdict: 'match',
        });
        expect(f.severity).toBe('HIGH');
        expect(f.status).toBe('OPEN');
        expect(f.isVerified()).toBe(true);
    });

    test('an unverified verdict is not verified', () => {
        const f = new DorkFinding({ verdict: 'unverified', reason: 'provider runs operators degraded' });
        expect(f.isVerified()).toBe(false);
    });

    test('falls back to OPEN for an unknown status and carries no raw snippet field', () => {
        const f = new DorkFinding({ status: 'bogus', evidenceHint: 'DB_PA••••' });
        expect(f.status).toBe('OPEN');
        expect(f.evidenceHint).toBe('DB_PA••••');
        expect('snippet' in f).toBe(false);
    });
});
