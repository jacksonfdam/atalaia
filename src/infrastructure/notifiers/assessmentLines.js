/**
 * The two optional alert lines that carry the model's assessment of a breach
 * incident or recon finding. Labelled as the model's, so it is never read as the
 * rule severity printed above it. Nothing when there is no assessment or it
 * failed.
 *
 * @param {{ summary?: string, risk?: string, reasoning?: string, model?: string, error?: string }|null|undefined} assessment
 * @returns {string[]}
 */
export function assessmentLines(assessment) {
    if (!assessment?.summary || assessment.error) return [];
    return [
        `AI risk (${assessment.model ?? 'model'}): ${assessment.risk} — ${assessment.reasoning ?? ''}`.trimEnd(),
        `Summary: ${assessment.summary}`,
    ];
}
