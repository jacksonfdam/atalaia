import { incidentKindOf, isValidIncidentKind } from '../../../src/domain/enums/IncidentKind.js';

describe('incidentKindOf', () => {
    test.each([
        ['7:darkweb:abc.onion', 'darkweb'],
        ['7:ransomware:lockbit', 'ransomware'],
        ['7:leakcheck', 'other'],
        ['7:hibp:darkweb', 'other'],
        [null, 'other'],
    ])('%s is %s', (fingerprint, kind) => {
        expect(incidentKindOf(fingerprint)).toBe(kind);
    });

    test('only the three kinds are valid', () => {
        expect(isValidIncidentKind('darkweb')).toBe(true);
        expect(isValidIncidentKind('leak')).toBe(false);
    });
});
