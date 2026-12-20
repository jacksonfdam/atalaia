/**
 * What every recon check is, how bad it is by default, and how to fix it.
 *
 * The fix is read from here when a finding is shown, never copied into the
 * findings table, so improving the text improves every open finding (the same
 * rule the dork templates follow). A test fails the build if an id a check
 * family can emit has no entry here.
 *
 * @typedef {object} CheckInfo
 * @property {'takeover'|'mail'} family
 * @property {string} title
 * @property {'LOW'|'MEDIUM'|'HIGH'|'CRITICAL'} defaultSeverity
 * @property {string} remediation
 */

/** @type {Readonly<Record<string, CheckInfo>>} */
export const CHECK_CATALOG = Object.freeze({
    'takeover.dangling_provider': {
        family: 'takeover',
        title: 'Subdomain points at a deleted third-party resource',
        defaultSeverity: 'HIGH',
        remediation:
            'Delete the DNS record, or re-create the resource at the provider so the name is yours again. Until then anyone can claim it and serve content under your domain.',
    },
    'takeover.dangling_cname': {
        family: 'takeover',
        title: 'CNAME target does not exist',
        defaultSeverity: 'MEDIUM',
        remediation:
            'Remove the CNAME if nothing uses it. If the target name was yours, re-register it; if it belongs to a provider, confirm the resource still exists.',
    },
    'takeover.provider_error_page': {
        family: 'takeover',
        title: 'Subdomain serves a "resource not found" page from a takeover-prone provider',
        defaultSeverity: 'HIGH',
        remediation:
            'Delete the DNS record, or re-create the site or bucket at the provider under your account. The provider is telling visitors the name is unclaimed.',
    },
    'mail.spf_missing': {
        family: 'mail',
        title: 'No SPF record',
        defaultSeverity: 'MEDIUM',
        remediation:
            'Publish a TXT record starting v=spf1 that lists the services allowed to send for the domain and ends in -all. A domain that sends no mail should publish v=spf1 -all.',
    },
    'mail.spf_multiple': {
        family: 'mail',
        title: 'More than one SPF record',
        defaultSeverity: 'MEDIUM',
        remediation:
            'Merge the SPF records into one. Two v=spf1 records are a permanent error, so receivers ignore SPF for the domain.',
    },
    'mail.spf_permissive': {
        family: 'mail',
        title: 'SPF allows every sender (+all)',
        defaultSeverity: 'HIGH',
        remediation:
            'Replace +all with -all (or ~all while you finish an audit). +all authorises anyone on the internet to send mail as this domain.',
    },
    'mail.spf_neutral': {
        family: 'mail',
        title: 'SPF does not say what to do with other senders',
        defaultSeverity: 'MEDIUM',
        remediation:
            'End the record with -all (or ~all). A ?all ending, or none at all, tells receivers to treat unlisted senders as neutral.',
    },
    'mail.spf_lookup_limit': {
        family: 'mail',
        title: 'SPF needs more than 10 DNS lookups',
        defaultSeverity: 'MEDIUM',
        remediation:
            'Flatten or trim the include chain. SPF allows 10 DNS-lookup terms; past that receivers treat the record as a permanent error and ignore it.',
    },
    'mail.dmarc_missing': {
        family: 'mail',
        title: 'No DMARC record',
        defaultSeverity: 'MEDIUM',
        remediation:
            'Publish a TXT record at _dmarc.<domain> such as v=DMARC1; p=quarantine; rua=mailto:you@example.com. Start with p=none only to collect reports, then enforce.',
    },
    'mail.dmarc_invalid': {
        family: 'mail',
        title: 'DMARC record is malformed',
        defaultSeverity: 'MEDIUM',
        remediation:
            'Publish exactly one record at _dmarc.<domain> that starts v=DMARC1 and carries a valid p= tag (none, quarantine or reject).',
    },
    'mail.dmarc_monitor_only': {
        family: 'mail',
        title: 'DMARC is in monitoring mode (p=none)',
        defaultSeverity: 'LOW',
        remediation:
            'Move the policy to p=quarantine and then p=reject once the reports show your legitimate senders pass. p=none enforces nothing.',
    },
    'mail.dmarc_subdomain_open': {
        family: 'mail',
        title: 'DMARC enforces the domain but not its subdomains (sp=none)',
        defaultSeverity: 'LOW',
        remediation:
            'Remove sp=none or set it to quarantine or reject, so mail from made-up subdomains is held to the same policy.',
    },
    'mail.dkim_not_found': {
        family: 'mail',
        title: 'No DKIM key found at the common selectors',
        defaultSeverity: 'LOW',
        remediation:
            'Confirm your mail provider signs outgoing mail with DKIM and that its selector is published. This check only tries common selector names, so a miss is not proof of a problem.',
    },
});

/** @param {string} checkId @returns {CheckInfo|null} */
export function checkInfo(checkId) {
    return CHECK_CATALOG[checkId] ?? null;
}
