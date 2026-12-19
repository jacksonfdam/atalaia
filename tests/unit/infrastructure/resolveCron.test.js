import { resolveCron } from '../../../src/infrastructure/queue/jobs.js';

describe('resolveCron', () => {
    afterEach(() => { delete process.env.TEST_REPORT_CRON; });

    test('an environment schedule uses its variable, else the fallback', async () => {
        const schedule = { env: 'TEST_REPORT_CRON', fallback: '0 9 * * 1' };
        expect(await resolveCron(schedule, async () => null)).toBe('0 9 * * 1');
        process.env.TEST_REPORT_CRON = '30 7 * * 2';
        expect(await resolveCron(schedule, async () => null)).toBe('30 7 * * 2');
    });

    test('a settings schedule uses the setting, else the fallback', async () => {
        const schedule = { setting: 'x.cron', fallback: '0 * * * *' };
        expect(await resolveCron(schedule, async () => '*/5 * * * *')).toBe('*/5 * * * *');
        expect(await resolveCron(schedule, async () => '')).toBe('0 * * * *');
    });
});
