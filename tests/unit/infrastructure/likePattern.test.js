import { likePattern } from '../../../src/infrastructure/db/likePattern.js';

describe('likePattern', () => {
    test('wraps the term for a substring match', () => {
        expect(likePattern('acme')).toBe('%acme%');
    });
    test('escapes the LIKE wildcards and the escape character itself', () => {
        expect(likePattern('100%_\\x')).toBe('%100\\%\\_\\\\x%');
    });
});
