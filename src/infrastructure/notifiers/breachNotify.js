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
 * Breach incident alerts, fanned out across the same channels the vulnerability
 * pipeline uses. Each channel decides for itself whether it is configured, and
 * each send is isolated in its own try/catch so one failing channel never aborts
 * the rest — the notifySubscribers pattern.
 *
 * The message carries only the masked evidence hint; a plaintext credential
 * never leaves here, just as it is never logged.
 */

const SEVERITY_MARK = { CRITICAL: '🔴', HIGH: '🟠', MEDIUM: '🟡', LOW: '🟢', UNKNOWN: '⚪️' };

/** Plain-text summary shared by every channel. */
export function summarize(incident) {
    const e = incident.evidence ?? {};
    const mark = SEVERITY_MARK[incident.severity] ?? '⚪️';
    const lines = [
        `${mark} Breach exposure — ${incident.title}`,
        `Severity: ${incident.severity}`,
        e.assetValue ? `Asset: ${e.assetValue}` : null,
        `Source: ${incident.sourceName ?? 'unknown'}`,
        `Records: ${incident.recordCount}`,
        e.evidenceHint ? `Evidence: ${e.evidenceHint}` : null,
        e.verdict === 'unverified' && e.reason ? `Note: ${e.reason}` : null,
        ...assessmentLines(incident.assessment),
    ].filter(Boolean);
    return { title: `Breach exposure — ${incident.title}`, text: lines.join('\n') };
}

async function toSlack(incident, text) {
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
        logger.info({ incident: incident.id }, 'Sent Slack breach alert');
        return true;
    } catch (err) {
        logger.error({ err: describeWebhookFailure(err), incident: incident.id }, 'Slack breach alert failed');
        return false;
    }
}

async function toTeams(incident, summary, text) {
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
        logger.info({ incident: incident.id }, 'Sent Teams breach alert');
        return true;
    } catch (err) {
        logger.error({ err: describeWebhookFailure(err), incident: incident.id }, 'Teams breach alert failed');
        return false;
    }
}

async function toDiscord(incident, text) {
    const config = await resolveDiscordConfig();
    if (!config.ready) return;
    try {
        await axios.post(config.webhookUrl, { content: text.slice(0, 1900) }, { timeout: TIMEOUT_MS });
        logger.info({ incident: incident.id }, 'Sent Discord breach alert');
        return true;
    } catch (err) {
        logger.error({ err: describeWebhookFailure(err), incident: incident.id }, 'Discord breach alert failed');
        return false;
    }
}

async function toTelegram(incident, text) {
    const config = await resolveTelegramConfig();
    if (!config.ready) return;
    try {
        await callTelegram(config.botToken, 'sendMessage', {
            chat_id: config.chatId,
            text: escapeHtml(text),
            parse_mode: 'HTML',
            disable_web_page_preview: true,
        });
        logger.info({ incident: incident.id }, 'Sent Telegram breach alert');
        return true;
    } catch (err) {
        logger.error({ err: describeWebhookFailure(err), incident: incident.id }, 'Telegram breach alert failed');
        return false;
    }
}

/**
 * Alert every configured channel about a breach incident.
 * @param {import('../../domain/entities/Incident.js').default} incident
 * @returns {Promise<Array<{ channel: string, ok: boolean }>>} the configured channels and whether each send worked
 */
export async function notifyBreachIncident(incident) {
    const summary = summarize(incident);
    // Independent sends; one channel failing must not block the others.
    return deliver({
        slack: toSlack(incident, summary.text),
        teams: toTeams(incident, summary, summary.text),
        discord: toDiscord(incident, summary.text),
        telegram: toTelegram(incident, summary.text),
    });
}
