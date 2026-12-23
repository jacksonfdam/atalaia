/**
 * The DarkNetArmy breach source. Operator-authorized Playwright collection;
 * behaviour lives in the shared factory, this file only binds the name.
 */
import { createForumSource } from './browserSourceFactory.js';

const source = createForumSource('darknetarmy');

export const unconfiguredReason = source.unconfiguredReason;
export const fetch = source.fetch;
