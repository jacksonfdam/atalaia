import { describe, test, expect } from '@jest/globals';

const { WRITABLE_SETTINGS } = await import('#app/infrastructure/settings.js');

const byKey = Object.fromEntries(WRITABLE_SETTINGS.map(s => [s.key, s]));

describe('AI assessment settings', () => {
    test.each([
        ['aiAssessment.enabled', 'boolean', 'AI_ASSESSMENT_ENABLED', true],
        ['aiAssessment.timeoutSeconds', 'number', 'AI_ASSESSMENT_TIMEOUT_SECONDS', 20],
        ['aiAssessment.maxAlertDelaySeconds', 'number', 'AI_ASSESSMENT_MAX_ALERT_DELAY_SECONDS', 60],
    ])('%s is a %s pinned by %s, defaulting to %p', (key, type, env, fallback) => {
        const setting = byKey[key];
        expect(setting).toBeDefined();
        expect(setting.type).toBe(type);
        expect(setting.env).toBe(env);
        expect(setting.fallback({})).toBe(fallback);
        expect(setting.label).toBeTruthy();
    });

    test('config.json can switch assessment off', () => {
        expect(byKey['aiAssessment.enabled'].fallback({ aiAssessment: { enabled: false } })).toBe(false);
    });
});
