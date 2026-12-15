/**
 * The breachforums forum breach source — operator-authorized Playwright collection.
 * All behaviour lives in the shared factory; this file only binds the name.
 */
import { createForumSource } from './browserSourceFactory.js';

const source = createForumSource('breachforums');

export const unconfiguredReason = source.unconfiguredReason;
export const fetch = source.fetch;
