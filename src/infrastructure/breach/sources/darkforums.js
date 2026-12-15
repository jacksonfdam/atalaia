/**
 * The DarkForums breach source — the live successor of BreachForums (Europol
 * 2026). Operator-authorized Playwright collection; behaviour lives in the
 * shared factory, this file only binds the name.
 */
import { createForumSource } from './browserSourceFactory.js';

const source = createForumSource('darkforums');

export const unconfiguredReason = source.unconfiguredReason;
export const fetch = source.fetch;
