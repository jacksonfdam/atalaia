import axios from 'axios';
import logger from '../logger.js';
import { resolveSlackConfig } from './slackConfig.js';
import { resolveTeamsConfig } from './teamsConfig.js';
import { resolveDiscordConfig } from './discordConfig.js';
import { resolveTelegramConfig } from './telegramConfig.js';
import { callTelegram, escapeHtml } from './notifyTelegram.js';
import { describeWebhookFailure } from './webhookError.js';
import { assessmentLines } from './assessmentLines.js';
import { deliver } from './alertDelivery.js';

const TIMEOUT_MS = 10_000;

/**
 * Recon exposure alerts, fanned out across the same channels the vulnerability
 * and breach pipelines use. Each channel decides for itself whether it is
 * configured, and each send is isolated so one failing channel never aborts the
 * rest — the notifySubscribers pattern.
 *
 * The message carries the exposed URL, its category and severity, and the masked
 * evidence hint only. A result snippet can hold a credential, so the raw snippet
 * never reaches here (the finding entity has no such field) and never leaves.
 */

const SEVERITY_MARK = { CRITICAL: '🔴', HIGH: '🟠', MEDIUM: '🟡', LOW: '🟢', UNKNOWN: '⚪️' };

export function summarize(finding) {
    const mark = SEVERITY_MARK[finding.severity] ?? '⚪️';
    const title = `Recon exposure — ${finding.assetValue}`;
    const lines = [
        `${mark} ${title}`,
        `Severity: ${finding.severity}`,
        `Category: ${finding.category ?? 'unknown'}`,
        `URL: ${finding.url}`,
        `Provider: ${finding.provider}`,
        finding.evidenceHint ? `Evidence: ${finding.evidenceHint}` : null,
        finding.remediation ? `Fix: ${finding.remediation}` : null,
        finding.verdict === 'unverified' && finding.reason ? `Note: ${finding.reason}` : null,
        ...assessmentLines(finding.assessment),
    ].filter(Boolean);
    return { title, text: lines.join('\n') };
}

const EVIDENCE_MAX = 300;

/** One line of a check's evidence: arrays read as a path (a → b), the rest as key=value. */
function evidenceLine(evidence) {
    const text = Object.entries(evidence ?? {})
        .map(([key, value]) => (key === 'chain' && Array.isArray(value) ? value.join(' → ') : `${key}=${Array.isArray(value) ? value.join(' → ') : value}`))
        .join(', ');
    return text.length > EVIDENCE_MAX ? `${text.slice(0, EVIDENCE_MAX)}…` : text;
}

/** The alert for one recon check (takeover or mail): public DNS evidence only, so nothing is masked. */
export function summarizeCheck(check) {
    const mark = SEVERITY_MARK[check.severity] ?? '⚪️';
    const title = `Recon check — ${check.assetValue}`;
    const lines = [
        `${mark} ${title}`,
        `Severity: ${check.severity}`,
        `Check: ${check.title}`,
        `Subject: ${check.subject}`,
        Object.keys(check.evidence ?? {}).length ? `Evidence: ${evidenceLine(check.evidence)}` : null,
        check.remediation ? `Fix: ${check.remediation}` : null,
        check.verdict === 'unverified' && check.reason ? `Note: ${check.reason}` : null,
    ].filter(Boolean);
    return { title, text: lines.join('\n') };
}

async function toSlack(finding, text) {
    const config = await resolveSlackConfig();
    if (!config.ready) return;
    try {
        if (config.webhookUrl) {
            await axios.post(config.webhookUrl, { text }, { timeout: TIMEOUT_MS });
        } else if (config.botToken) {
            await axios.post(
                'https://slack.com/api/chat.postMessage',
                { channel: config.channel ?? config.target?.value, text },
                { timeout: TIMEOUT_MS, headers: { Authorization: `Bearer ${config.botToken}` } }
            );
        }
        logger.info({ finding: finding.id }, 'Sent Slack recon alert');
        return true;
    } catch (err) {
        logger.error({ err: describeWebhookFailure(err), finding: finding.id }, 'Slack recon alert failed');
        return false;
    }
}

async function toTeams(finding, summary, text) {
    const config = await resolveTeamsConfig();
    if (!config.ready) return;
    try {
        await axios.post(
            config.webhookUrl,
            {
                '@type': 'MessageCard',
                '@context': 'http://schema.org/extensions',
                summary: summary.title,
                themeColor: 'D73A4A',
                title: summary.title,
                text: text.replace(/\n/g, '\n\n'),
            },
            { timeout: TIMEOUT_MS }
        );
        logger.info({ finding: finding.id }, 'Sent Teams recon alert');
        return true;
    } catch (err) {
        logger.error({ err: describeWebhookFailure(err), finding: finding.id }, 'Teams recon alert failed');
        return false;
    }
}

async function toDiscord(finding, text) {
    const config = await resolveDiscordConfig();
    if (!config.ready) return;
    try {
        await axios.post(config.webhookUrl, { content: text.slice(0, 1900) }, { timeout: TIMEOUT_MS });
        logger.info({ finding: finding.id }, 'Sent Discord recon alert');
        return true;
    } catch (err) {
        logger.error({ err: describeWebhookFailure(err), finding: finding.id }, 'Discord recon alert failed');
        return false;
    }
}

async function toTelegram(finding, text) {
    const config = await resolveTelegramConfig();
    if (!config.ready) return;
    try {
        await callTelegram(config.botToken, 'sendMessage', {
            chat_id: config.chatId,
            text: escapeHtml(text),
            parse_mode: 'HTML',
            disable_web_page_preview: true,
        });
        logger.info({ finding: finding.id }, 'Sent Telegram recon alert');
        return true;
    } catch (err) {
        logger.error({ err: describeWebhookFailure(err), finding: finding.id }, 'Telegram recon alert failed');
        return false;
    }
}

/**
 * Alert every configured channel about one recon finding.
 * @param {import('../../domain/entities/DorkFinding.js').default} finding
 * @returns {Promise<Array<{ channel: string, ok: boolean }>>} the configured channels and whether each send worked
 */
export async function notifyReconFinding(finding) {
    const summary = summarize(finding);
    // Independent sends; one channel failing must not block the others.
    return deliver({
        slack: toSlack(finding, summary.text),
        teams: toTeams(finding, summary, summary.text),
        discord: toDiscord(finding, summary.text),
        telegram: toTelegram(finding, summary.text),
    });
}

/**
 * Alert every configured channel about one recon check. The senders only read
 * `id` (for the log line), so a check goes through the same ones a finding does.
 * @param {object} check a stored check (see reconCheckStore)
 * @returns {Promise<Array<{ channel: string, ok: boolean }>>}
 */
export async function notifyReconCheck(check) {
    const summary = summarizeCheck(check);
    return deliver({
        slack: toSlack(check, summary.text),
        teams: toTeams(check, summary, summary.text),
        discord: toDiscord(check, summary.text),
        telegram: toTelegram(check, summary.text),
    });
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The message for a registration alert: `{ type: 'nameservers', assetValue,
 * added, removed }` or `{ type: 'expiry', assetValue, date, daysLeft }`.
 * Registration data holds no contact details here, so there is nothing to mask.
 */
export function summarizeSurfaceAlert(alert) {
    if (alert.type === 'nameservers') {
        const title = `Nameservers changed — ${alert.assetValue}`;
        const lines = [
            `🔴 ${title}`,
            alert.added?.length ? `Added: ${alert.added.join(', ')}` : null,
            alert.removed?.length ? `Removed: ${alert.removed.join(', ')}` : null,
            'If you did not make this change, check the registrar account now: a changed nameserver set can mean the domain was hijacked.',
        ].filter(Boolean);
        return { title, text: lines.join('\n') };
    }
    const title = `Domain expiry — ${alert.assetValue}`;
    const when =
        alert.daysLeft > 0 ? `expires in ${plural(alert.daysLeft, 'day')}`
        : alert.daysLeft === 0 ? 'expires today'
        : `expired ${plural(-alert.daysLeft, 'day')} ago`;
    return { title, text: [`🟠 ${title}`, `${alert.assetValue} ${when} (${alert.date}).`, 'Renew it, or confirm it is meant to lapse.'].join('\n') };
}

/**
 * Alert every configured channel about one registration event.
 * @returns {Promise<Array<{ channel: string, ok: boolean }>>}
 */
export async function notifySurfaceAlert(alert) {
    const summary = summarizeSurfaceAlert(alert);
    const ref = { id: `surface-${alert.type}-${alert.assetValue}` };
    return deliver({
        slack: toSlack(ref, summary.text),
        teams: toTeams(ref, summary, summary.text),
        discord: toDiscord(ref, summary.text),
        telegram: toTelegram(ref, summary.text),
    });
}
