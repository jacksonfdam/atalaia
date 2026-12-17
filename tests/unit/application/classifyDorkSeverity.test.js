import { describe, test, expect } from '@jest/globals';

const { classifyDorkSeverity } = await import('#app/application/classifyDorkSeverity.js');

describe('classifyDorkSeverity', () => {
    test('credential/juicy-info categories are CRITICAL', () => {
        expect(classifyDorkSeverity({ category: 'FILES_PASSWORDS' })).toBe('CRITICAL');
        expect(classifyDorkSeverity({ category: 'FILES_JUICY_INFO' })).toBe('CRITICAL');
    });

    test('vulnerable files, error messages and network data are HIGH', () => {
        expect(classifyDorkSeverity({ category: 'VULNERABLE_FILES' })).toBe('HIGH');
        expect(classifyDorkSeverity({ category: 'ERROR_MESSAGES' })).toBe('HIGH');
        expect(classifyDorkSeverity({ category: 'NETWORK_VULN_DATA' })).toBe('HIGH');
    });

    test('login portals, sensitive dirs, advisories and footholds are MEDIUM', () => {
        expect(classifyDorkSeverity({ category: 'LOGIN_PORTALS' })).toBe('MEDIUM');
        expect(classifyDorkSeverity({ category: 'SENSITIVE_DIRECTORIES' })).toBe('MEDIUM');
        expect(classifyDorkSeverity({ category: 'FOOTHOLDS' })).toBe('MEDIUM');
    });

    test('server detection, devices and other are LOW', () => {
        expect(classifyDorkSeverity({ category: 'WEB_SERVER_DETECTION' })).toBe('LOW');
        expect(classifyDorkSeverity({ category: 'ONLINE_DEVICES' })).toBe('LOW');
        expect(classifyDorkSeverity({ category: 'OTHER' })).toBe('LOW');
    });

    test('an unknown category is LOW, never a throw', () => {
        expect(classifyDorkSeverity({ category: 'NONSENSE' })).toBe('LOW');
        expect(classifyDorkSeverity({})).toBe('LOW');
    });
    test('the curated exposure categories carry their own severity', () => {
        for (const category of ['BACKUPS', 'CONFIGURATION', 'SOURCE_CONTROL']) {
            expect(classifyDorkSeverity({ category })).toBe('CRITICAL');
        }
        for (const category of ['LOGS_DEBUG', 'CLOUD_STORAGE']) {
            expect(classifyDorkSeverity({ category })).toBe('HIGH');
        }
        expect(classifyDorkSeverity({ category: 'DOCUMENTS' })).toBe('MEDIUM');
    });
    test('leaked data found by a term dork is HIGH', () => {
        expect(classifyDorkSeverity({ category: 'LEAKED_DATA' })).toBe('HIGH');
    });
});
