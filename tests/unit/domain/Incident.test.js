import { describe, test, expect } from '@jest/globals';

const { default: Incident } = await import('#app/domain/entities/Incident.js');

const make = (overrides = {}) =>
    new Incident({ fingerprint: '1:manual', title: 'Exposure of acme.com', severity: 'HIGH', ...overrides });

describe('Incident lifecycle', () => {
    test('starts OPEN and normalizes severity', () => {
        const incident = make({ severity: 'critical' });
        expect(incident.status).toBe('OPEN');
        expect(incident.severity).toBe('CRITICAL');
        expect(incident.isCritical()).toBe(true);
    });

    test('OPEN → ACKNOWLEDGED → RESOLVED, stamping resolvedAt', () => {
        const incident = make();
        incident.updateStatus('ACKNOWLEDGED', 'api:admin');
        expect(incident.status).toBe('ACKNOWLEDGED');
        expect(incident.resolvedAt).toBeNull();

        incident.updateStatus('RESOLVED', 'api:admin');
        expect(incident.status).toBe('RESOLVED');
        expect(incident.resolvedAt).not.toBeNull();
        expect(incident.statusChangedBy).toBe('api:admin');
    });

    test('rejects an invalid transition', () => {
        const incident = make();
        incident.updateStatus('RESOLVED', 'api');
        expect(() => incident.updateStatus('OPEN', 'api')).toThrow(/Invalid transition/);
    });

    test('rejects an unknown status', () => {
        expect(() => make().updateStatus('NOPE', 'api')).toThrow(/Invalid status/);
    });

    test('guards a non-object evidence blob', () => {
        expect(make({ evidence: null }).evidence).toEqual({});
    });
});
