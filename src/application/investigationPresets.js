import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Investigation presets, one list. Each names the report prompt in
 * `infrastructure/llm/prompts/`; the report's fixed `## ` sections are read
 * from that prompt, so the prompt and the section check can never disagree.
 *
 * The preset structure, grounding rules and pipeline are modelled on
 * apurvsinghgautam/robin (MIT).
 */

export const UNTRUSTED_OPEN = '<<<ATALAIA_UNTRUSTED_CONTENT>>>';
export const UNTRUSTED_CLOSE = '<<<END_ATALAIA_UNTRUSTED_CONTENT>>>';

const PROMPTS_DIR = path.resolve('src/infrastructure/llm/prompts');

function sectionsOf(file) {
    return readFileSync(path.join(PROMPTS_DIR, file), 'utf-8')
        .split(/\r?\n/)
        .filter(line => line.startsWith('## '))
        .map(line => line.slice(3).trim());
}

const DEFINITIONS = [
    { id: 'threat_intel', label: 'Threat intelligence', description: 'General cybercrime intelligence: artifacts, actors and next steps.', prompt: 'darkwebReport.threatIntel.txt', persona: 'a cybercrime threat-intelligence analyst' },
    { id: 'ransomware', label: 'Ransomware and malware', description: 'Ransomware groups, malware families, C2 infrastructure and TTPs.', prompt: 'darkwebReport.ransomware.txt', persona: 'a ransomware and malware intelligence analyst' },
    { id: 'identity', label: 'Personal identity exposure', description: 'Exposed personal data, where it is offered, and how usable it is.', prompt: 'darkwebReport.identity.txt', persona: 'a personal-exposure intelligence analyst' },
    { id: 'corporate', label: 'Corporate data leaks', description: 'Leaked corporate data, broker activity and business impact.', prompt: 'darkwebReport.corporate.txt', persona: 'a corporate-exposure intelligence analyst' },
];

export const INVESTIGATION_PRESETS = Object.freeze(
    DEFINITIONS.map(p => Object.freeze({ ...p, sections: Object.freeze(sectionsOf(p.prompt)) }))
);

/** @returns {typeof INVESTIGATION_PRESETS[number] | null} */
export function presetById(id) {
    return INVESTIGATION_PRESETS.find(p => p.id === id) ?? null;
}

// Any spelling of either marker, so a page cannot close its block early or
// open a fake one.
const MARKERS = /<<<\s*(?:END_)?ATALAIA_UNTRUSTED_CONTENT\s*>>>/gi;

/**
 * Wrap fetched text for a model: between the delimiters, with its address, and
 * with any delimiter text the page carried removed.
 * @param {string} url
 * @param {string} text
 * @returns {string}
 */
export function untrustedBlock(url, text) {
    const clean = value => String(value ?? '').replace(MARKERS, '[removed marker]');
    return `${UNTRUSTED_OPEN}\nSource: ${clean(url)}\n${clean(text)}\n${UNTRUSTED_CLOSE}`;
}
