import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const warn = jest.fn();
const info = jest.fn();
jest.unstable_mockModule('#app/infrastructure/logger.js', () => ({
    default: { warn, info, error: jest.fn(), debug: jest.fn() },
}));

const { unconfiguredReason, fetch: fetchLocal } = await import('#app/infrastructure/breach/sources/localDataset.js');
const { evaluateExposure } = await import('#app/application/breachExposure.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');

let tmpDir;

beforeEach(async () => {
    warn.mockReset();
    info.mockReset();
    delete process.env.BREACH_LOCAL_DATASET_DIR;
    invalidateSettings();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atalaia-local-dataset-'));
});

afterEach(async () => {
    delete process.env.BREACH_LOCAL_DATASET_DIR;
    invalidateSettings();
    if (tmpDir) {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

describe('localDataset connector', () => {
    test('reports unconfigured when BREACH_LOCAL_DATASET_DIR is unset or missing', async () => {
        expect(await unconfiguredReason()).toMatch(/BREACH_LOCAL_DATASET_DIR/);
        expect(await fetchLocal([{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }])).toEqual([]);

        process.env.BREACH_LOCAL_DATASET_DIR = path.join(tmpDir, 'does-not-exist');
        expect(await unconfiguredReason()).toMatch(/does not exist/i);
        expect(await fetchLocal([{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }])).toEqual([]);
    });

    test('streams files line by line, reuses manualImport normalisation, and never leaks secrets', async () => {
        await fs.writeFile(
            path.join(tmpDir, 'dump.txt'),
            'unrelated@other.com:ignore\nalice@acme.com:SuperSecretPass!\nmore unrelated\n'
        );
        await fs.writeFile(
            path.join(tmpDir, 'page.html'),
            '<p>bob@acme.com:AnotherSecret99</p><p>noise</p>\n'
        );
        await fs.writeFile(path.join(tmpDir, '.hidden'), 'alice@acme.com:HiddenSecret\n');
        await fs.mkdir(path.join(tmpDir, 'subdir'));

        process.env.BREACH_LOCAL_DATASET_DIR = tmpDir;
        expect(await unconfiguredReason()).toBeNull();

        const assets = [{ id: 1, kind: 'EMAIL_PATTERN', value: '*@acme.com' }];
        const items = await fetchLocal(assets);

        expect(items).toHaveLength(2);
        expect(items.map(i => i.ref).sort()).toEqual(['local://dump.txt', 'local://page.html']);

        const findings = evaluateExposure(assets, items, { sourceName: 'localdataset', sourceTier: 'standard' });
        expect(findings).toHaveLength(2);
        for (const finding of findings) {
            expect(finding.severity).toBe('CRITICAL');
            expect(finding.secret).toBe('plaintext');
            expect(finding.evidenceHint).not.toContain('SuperSecretPass!');
            expect(finding.evidenceHint).not.toContain('AnotherSecret99');
        }

        const logged = JSON.stringify([warn.mock.calls, info.mock.calls]);
        expect(logged).not.toContain('SuperSecretPass!');
        expect(logged).not.toContain('AnotherSecret99');
    });

    test('walks subdirectories recursively and keeps the relative path in the ref', async () => {
        await fs.mkdir(path.join(tmpDir, 'nested', 'deep'), { recursive: true });
        await fs.writeFile(
            path.join(tmpDir, 'nested', 'deep', 'leak.txt'),
            'noise\nalice@acme.com:NestedSecret\n'
        );

        process.env.BREACH_LOCAL_DATASET_DIR = tmpDir;
        const items = await fetchLocal([{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }]);

        expect(items).toHaveLength(1);
        expect(items[0].ref).toBe(`local://${path.join('nested', 'deep', 'leak.txt')}`);
    });

    test('stamps the whole file line count as recordCount, so a bulk dump is not collapsed to 1', async () => {
        const lines = [];
        for (let i = 0; i < 1199; i += 1) lines.push(`filler-${i}@nomatch.example`);
        lines.push('alice@acme.com is mentioned here'); // 1200th non-empty line, a mention (no secret)
        await fs.writeFile(path.join(tmpDir, 'bulk.txt'), `${lines.join('\n')}\n`);

        process.env.BREACH_LOCAL_DATASET_DIR = tmpDir;
        const items = await fetchLocal([{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }]);

        expect(items).toHaveLength(1);
        expect(items[0].recordCount).toBe(1200);
    });
});
