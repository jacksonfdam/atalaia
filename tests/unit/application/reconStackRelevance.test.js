import { describe, test, expect } from '@jest/globals';

const { partitionByStack, stackTokens, templateRelevance, tokensOf } = await import('#app/application/reconStackRelevance.js');
const { generateReconChecklists } = await import('#app/application/generateReconChecklist.js');

const profile = (...signals) => ({ filtered: true, source: 'repositories', repositories: 1, tokens: stackTokens(signals) });

const generic = { id: 1, category: 'FILES_PASSWORDS', title: 'env', dork: 'filetype:env', tags: ['secrets', 'env'], enabled: true };
const jenkins = { id: 2, category: 'FOOTHOLDS', title: 'jenkins', dork: 'intitle:"Dashboard [Jenkins]"', tags: ['jenkins', 'ci'], enabled: true };
const phpmyadmin = { id: 3, category: 'LOGIN_PORTALS', title: 'pma', dork: 'inurl:phpmyadmin', tags: ['phpmyadmin', 'database'], enabled: true };
const phpinfo = { id: 4, category: 'WEB_SERVER_DETECTION', title: 'phpinfo', dork: 'intitle:"phpinfo()"', tags: ['phpinfo', 'server'], enabled: true };

describe('tokensOf', () => {
    test('splits image and package names but never on dots', () => {
        expect(tokensOf('jenkins/jenkins:lts')).toEqual(['jenkins/jenkins:lts', 'jenkins', 'lts']);
        expect(tokensOf('org.apache.commons')).toEqual(['org.apache.commons']);
    });
});

describe('templateRelevance', () => {
    test('a dork with no technology tag is always relevant', () => {
        expect(templateRelevance(generic, profile('typescript')).relevant).toBe(true);
    });

    test('drops a technology dork when the stack lacks it, with a reason', () => {
        const verdict = templateRelevance(jenkins, profile('typescript', 'react'));
        expect(verdict.relevant).toBe(false);
        expect(verdict.reason).toMatch(/jenkins/);
    });

    test('keeps it when a repository topic, image or package names the technology', () => {
        expect(templateRelevance(jenkins, profile('jenkins')).relevant).toBe(true);
        expect(templateRelevance(jenkins, profile('jenkins/jenkins')).relevant).toBe(true);
    });

    test('PHP language or Composer ecosystem pulls in phpinfo, not phpMyAdmin', () => {
        const stack = profile('PHP', 'COMPOSER', 'laravel/framework');
        expect(templateRelevance(phpinfo, stack).relevant).toBe(true);
        expect(templateRelevance(phpmyadmin, stack).relevant).toBe(false);
    });

    test('an unfiltered profile (no stack data) keeps everything', () => {
        const none = { filtered: false, source: 'none', repositories: 0, tokens: new Set() };
        expect(partitionByStack([generic, jenkins], none).omitted).toEqual([]);
    });
});

describe('generateReconChecklists', () => {
    const templates = [generic, jenkins];

    test('renders every domain and reports what the stack filter left out', () => {
        const out = generateReconChecklists(['a.com', 'b.com'], templates, { profile: profile('typescript') });
        expect(out.domains.map(d => d.domain)).toEqual(['a.com', 'b.com']);
        for (const d of out.domains) expect(d.groups.flatMap(g => g.items).map(i => i.id)).toEqual([1]);
        expect(out.stack.filtered).toBe(true);
        expect(out.stack.omitted).toEqual([{ id: 2, title: 'jenkins', reason: expect.stringMatching(/jenkins/) }]);
    });

    test('includeAll returns the whole catalog and says it is unfiltered', () => {
        const out = generateReconChecklists(['a.com'], templates, { profile: profile('typescript'), includeAll: true });
        expect(out.domains[0].groups.flatMap(g => g.items)).toHaveLength(2);
        expect(out.stack.filtered).toBe(false);
        expect(out.stack.omitted).toEqual([]);
    });
});
