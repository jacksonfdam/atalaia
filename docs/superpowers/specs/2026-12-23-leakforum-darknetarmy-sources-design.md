# Leakforum and DarkNetArmy breach sources — design

Date: 2026-12-23. Size: small change.

## Intent

The operator has their own accounts on Leakforum.io and DarkNetArmy.st and wants the Breach Monitor to search them for the monitored assets, with credentials entered on the console's Breach sources page. A longer list of ~110 forums was also triaged for what else is worth adding.

## Goals

- Two new `browser` sources, `leakforum` and `darknetarmy`, off by default and inert until credentials (or a session) are stored.
- Credentials entered through the existing generic form on the sources page, stored encrypted by the existing path.
- Documentation of both, including the DarkNetArmy CAPTCHA limitation.

## Non-goals / anti-goals

- No CAPTCHA solving, no anti-bot evasion, no account rotation. A login that needs a CAPTCHA fails cleanly.
- No new credential storage, endpoints or UI unless the generic form proves not to cover a browser source (to verify during implementation).
- No sources for the rest of the list in this change.

## Findings (probed 2026-12-23)

- `leakforum.io`: MyBB, reachable, login at `member.php?action=login`, fields `username` / `password`, search at `search.php`. The `.org` domain in the list is parked.
- `darknetarmy.st`: XenForo behind Cloudflare, login at `/login/` (fields `login` / `password`) with a login CAPTCHA. Password login cannot work unattended, so it relies on the existing session-state upload (`PUT /sources/:name/session`).

## Triage of the list (from knowledge, liveness unverified except above)

- Add (credential dumps, combolists, stealer logs): Leakforum.io, DarkNetArmy, Cracking.org, Leakzone, Altenen, Lolz.guru.
- Maybe, after a liveness and markup check: Cracked.io, Nulled, Demon Forums, CrackingX, Crackia, Combolist.
- Skip: carding forums (card data, not domain or email matching), security and reverse-engineering forums (no leaks), parked or dead domains, Hack Forums (noise).

## Approaches

1. **Preset sources per forum** (chosen): one recipe, one 10-line source file and one registry entry each, like `darkforums`. Fits "registries over switches" and gives each forum its own credentials row, run state and console entry.
2. Use the generic `playwright` entry with an operator recipe: no code, but one forum only, and the operator must write selectors.
3. A data-driven forum list in config: more flexible, but a second list beside the registry and more than two forums justify now (YAGNI).

## Design

- `forumRecipes.js`: add `leakforum` (MyBB: login URL, `input[name="username"]`, `input[name="password"]`, `input[type="submit"][name="submit"]`, logout link as logged-in marker, `search.php?action=do_search&keywords={asset}`, result selector `.inline_row, #posts`) and `darknetarmy` (XenForo, same shape as `xss`, domain `darknetarmy.st`).
- `sources/leakforum.js`, `sources/darknetarmy.js`: bind the name via `createForumSource`.
- `breachSourceRegistry.js`: two entries, `kind: 'browser'`, `tier: 'standard'`, `defaultEnabled: false`. The DarkNetArmy `disabledReason` says it needs a stored session because of the login CAPTCHA.
- `docs/breach-monitor.md`: add both to the forum collector section, with the CAPTCHA note.
- Test: both recipes are complete (`isCompleteRecipe`), and both names are in the registry as `browser`.

## Left to the builder

- Confirm the sources page renders the credentials form for the new entries; fix only if it does not.
- Final selectors for the results container, checked against the live markup where possible without a logged-in session. Stale selectors are accepted by design (zero items, logged reason).
- The `docs/README.md` index needs no change (no new page).

## Calls I made (check these)

- Recipe selectors for the logged-in marker, submit button and result container are best-effort.
- The triage verdicts above come from memory, not live checks.
- The spec is written but not committed.
