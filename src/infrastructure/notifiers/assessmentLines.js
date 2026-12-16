/**
 * The two optional alert lines that carry the model's assessment of a breach
 * incident or recon finding. Labelled as the model's, so it is never read as the
 * rule severity printed above it. Nothing when there is no assessment or it
 * failed.
 *
 * The text is the model's, so it is defanged: angle brackets go (Slack's
 * <!channel> and <@U…>, Discord's <@id>, Teams' <at>), and @everyone, @here
 * and @channel get a zero-width space so they read the same but ping no one.
 *
 * @param {{ summary?: string, risk?: string, reasoning?: string, model?: string, error?: string }|null|undefined} assessment
 * @returns {string[]}
 */
export function assessmentLines(assessment) {
    if (!assessment?.summary || assessment.error) return [];
    return [
        `AI risk (${defang(assessment.model ?? 'model')}): ${assessment.risk} — ${defang(assessment.reasoning ?? '')}`.trimEnd(),
        `Summary: ${defang(assessment.summary)}`,
    ];
}

function defang(text) {
    return String(text)
        .replace(/[<>]/g, '')
        .replace(/@(everyone|here|channel)\b/gi, '@\u200b$1');
}
