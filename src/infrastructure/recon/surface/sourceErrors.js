/**
 * A source that is being rate limited. Thrown from `collect`, it fails the
 * source for this domain like any error, and also tells the runner to stop
 * asking that source for the rest of the run, so one throttled API is not
 * hammered once per remaining domain.
 */
export class SourceRateLimited extends Error {
    /**
     * @param {string} message
     * @param {{ retryAfterSeconds?: number|null }} [options]
     */
    constructor(message, { retryAfterSeconds = null } = {}) {
        super(message);
        this.name = 'SourceRateLimited';
        this.retryAfterSeconds = retryAfterSeconds;
    }
}
