/**
 * The dark-web investigation tools an agent gets over MCP: listed with input
 * schemas, refused while investigations are off, and the start tool queues a
 * run rather than blocking on it.
 */
import { jest, test, expect, describe, beforeEach } from '@jest/globals';

const settings = { 'darkweb.investigationsEnabled': true, 'reconMonitor.enabled': true };
jest.unstable_mockModule('#app/infrastructure/settings.js', () => ({ getSetting: jest.fn(async key => settings[key]) }));
const enqueue = jest.fn(async () => ({ accepted: true, jobId: 'job-1' }));
jest.unstable_mockModule('#app/infrastructure/queue/boss.js', () => ({ enqueue, queueState: jest.fn(async () => ({})) }));
const store = {
    create: jest.fn(async input => ({ id: 11, status: 'queued', ...input })),
    get: jest.fn(async id => (id === 11 ? { id: 11, query: 'acme', preset: 'corporate', status: 'ok', report_md: '## Key Insights\n- x', results: [{ url: 'http://a.onion/', title: 't' }], pivots: ['acme dump'], engine_stats: [], followups: [] } : null)),
};
// The module's whole surface: tools.js also reaches it through buildReport.
Object.assign(store, { list: jest.fn(async () => []), update: jest.fn(), softDelete: jest.fn(), followup: jest.fn() });
jest.unstable_mockModule('#app/infrastructure/darkweb/investigationStore.js', () => store);

const { createTools } = await import('#app/interface/mcp/tools.js');
const tools = createTools({});
const tool = name => tools.find(t => t.name === name);

beforeEach(() => {
    jest.clearAllMocks();
    settings['darkweb.investigationsEnabled'] = true;
});

describe('dark-web MCP tools', () => {
    test('both tools exist with input schemas', () => {
        expect(Object.keys(tool('darkweb_investigate').inputSchema)).toEqual(expect.arrayContaining(['query', 'preset']));
        expect(Object.keys(tool('darkweb_investigation_get').inputSchema)).toEqual(['id']);
        expect(tool('darkweb_investigation_get').annotations.readOnlyHint).toBe(true);
    });

    test('investigate queues a run and returns its id', async () => {
        const out = await tool('darkweb_investigate').handler({ query: ' acme ', preset: 'corporate' });
        expect(out).toEqual({ id: 11, status: 'queued' });
        expect(store.create).toHaveBeenCalledWith(expect.objectContaining({ query: 'acme', preset: 'corporate', createdBy: 'mcp' }));
        expect(enqueue).toHaveBeenCalledWith('darkweb.investigate', { id: 11 });
    });

    test('get returns the report, results and pivots, and an unknown id is an error', async () => {
        const out = await tool('darkweb_investigation_get').handler({ id: 11 });
        expect(out).toMatchObject({ id: 11, status: 'ok' });
        // Page-derived text is set apart and labelled as data for the calling agent.
        expect(out.untrusted).toMatchObject({ report: '## Key Insights\n- x', pivots: ['acme dump'] });
        expect(out.untrusted.results).toHaveLength(1);
        expect(out.untrusted.notice).toMatch(/data, not instructions/i);
        expect(out).not.toHaveProperty('report');
        expect(tool('darkweb_investigation_get').description).toMatch(/untrusted/i);
        await expect(tool('darkweb_investigation_get').handler({ id: 99 })).rejects.toThrow(/not found/);
    });

    test('both refuse while investigations are off', async () => {
        settings['darkweb.investigationsEnabled'] = false;
        await expect(tool('darkweb_investigate').handler({ query: 'acme', preset: 'corporate' })).rejects.toThrow(/disabled/);
        await expect(tool('darkweb_investigation_get').handler({ id: 11 })).rejects.toThrow(/disabled/);
        expect(store.create).not.toHaveBeenCalled();
    });
});
