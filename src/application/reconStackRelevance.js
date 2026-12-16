/**
 * Which catalog dorks are worth running for the stack the operator ships.
 *
 * A dork tagged `jenkins` finds exposed Jenkins dashboards; for a team with no
 * Jenkins it is noise in the checklist and a wasted query in the active scan.
 * Relevance is read from the template's tags against a profile of the stack
 * (see loadStackProfile.js).
 *
 * Only tags listed in STACK_TAGS name a technology. Every other tag (`secrets`,
 * `backup`, `listing`…) describes the kind of exposure, applies to any site, and
 * never narrows. A template with at least one technology tag is relevant when at
 * least one of them is found in the stack; a template with none always is.
 *
 * One list, like the other registries: a new technology-specific dork is
 * supported by adding its tag here, not by branching anywhere else.
 *
 * Pure: no I/O.
 */

/**
 * tag → the stack tokens that prove the technology is in use. A token is a whole
 * word of a language, topic, ecosystem, package or image name (see `tokensOf`),
 * so `php` matches the PHP language and the `php` image but not `phpstan`.
 */
export const STACK_TAGS = Object.freeze({
    jenkins: ['jenkins', 'jenkinsfile'],
    wordpress: ['wordpress', 'wp'],
    phpmyadmin: ['phpmyadmin'],
    phpinfo: ['php', 'composer'],
    apache: ['httpd', 'apache2'],
    laravel: ['laravel'],
    swagger: ['swagger', 'openapi', 'springfox', 'springdoc', 'flasgger', 'fastapi'],
    docker: ['docker', 'dockerfile', 'compose'],
    aws: ['aws', 's3', 'boto3', 'amazon'],
    azure: ['azure'],
    camera: ['camera', 'webcam', 'rtsp'],
    iot: ['iot', 'mqtt', 'embedded'],
});

/**
 * The comparable words of one signal: the whole value, and its pieces split on
 * the separators package and image names use. `jenkins/jenkins:lts` yields
 * `jenkins/jenkins:lts`, `jenkins`, `lts`. Dots are not a separator, so a Java
 * group id such as `org.apache.commons` never reads as the Apache web server.
 *
 * @param {string} signal
 * @returns {string[]}
 */
export function tokensOf(signal) {
    const whole = String(signal ?? '').trim().toLowerCase();
    if (!whole) return [];
    return [...new Set([whole, ...whole.split(/[/:@\s\-_]+/).filter(Boolean)])];
}

/**
 * @param {string[]} signals - raw language/topic/ecosystem/package/image names
 * @returns {Set<string>}
 */
export function stackTokens(signals) {
    const tokens = new Set();
    for (const signal of signals) for (const token of tokensOf(signal)) tokens.add(token);
    return tokens;
}

/**
 * @param {{ tags?: string[] }} template
 * @param {{ filtered: boolean, tokens: Set<string> }} profile
 * @returns {{ relevant: boolean, reason: string|null }} reason is set only when not relevant
 */
export function templateRelevance(template, profile) {
    if (!profile?.filtered) return { relevant: true, reason: null };

    const stackTags = (template.tags ?? []).map(t => String(t).toLowerCase()).filter(t => t in STACK_TAGS);
    if (stackTags.length === 0) return { relevant: true, reason: null };

    const found = stackTags.some(tag => STACK_TAGS[tag].some(token => profile.tokens.has(token)));
    return found
        ? { relevant: true, reason: null }
        : { relevant: false, reason: `no ${stackTags.join(' / ')} in your repositories` };
}

/**
 * Split templates into those worth running and those left out, each omission
 * with its reason so nothing is hidden silently.
 *
 * @template {{ tags?: string[] }} T
 * @param {T[]} templates
 * @param {{ filtered: boolean, tokens: Set<string> }} profile
 * @returns {{ relevant: T[], omitted: Array<{ template: T, reason: string }> }}
 */
export function partitionByStack(templates, profile) {
    const relevant = [];
    const omitted = [];
    for (const template of templates) {
        const verdict = templateRelevance(template, profile);
        if (verdict.relevant) relevant.push(template);
        else omitted.push({ template, reason: verdict.reason });
    }
    return { relevant, omitted };
}

/** The part of a profile worth sending to a client: where it came from, never the token list. */
export function describeStack(profile, omitted) {
    return {
        filtered: profile.filtered,
        source: profile.source,
        repositories: profile.repositories,
        omitted: omitted.map(({ template, reason }) => ({ id: template.id, title: template.title, reason })),
    };
}
