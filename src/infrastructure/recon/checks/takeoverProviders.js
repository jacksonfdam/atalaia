/**
 * Providers whose dangling CNAME targets can be claimed by someone else.
 *
 * Idea and a starting list from kicsiafaszom6-tech/osint-dork-generator (MIT,
 * reviewed at 978f50d), then vetted entry by entry against
 * EdOverflow/can-i-take-over-xyz on 2026-12-20. Only services that reference
 * lists as "Vulnerable" with a confirmed fingerprint ship; a wrong entry is a
 * false takeover alert, and that is worth more than coverage.
 *
 * Left out on purpose, with the reference's own status: GitHub Pages, Heroku,
 * Netlify, Shopify and Tumblr ("Edge case": a claim depends on domain
 * verification the operator may or may not have, so an error page proves
 * nothing); Ghost, Pantheon, Read the Docs and Readme.io (fingerprint not
 * confirmed); Fastly and Zendesk ("Not vulnerable"); trafficmanager.net and
 * azurefd.net (in the upstream list, not in the reference row).
 *
 * proof 'nxdomain' — the target name stops existing and anyone can register it.
 * proof 'http'     — the target resolves; an unclaimed resource answers with
 *                    `signature`, which only the opt-in HTTP probe can read.
 *
 * @typedef {object} TakeoverProvider
 * @property {string} service
 * @property {string} [suffix]    matched on a label boundary
 * @property {RegExp} [pattern]   for endpoints a suffix cannot express (regions)
 * @property {'nxdomain'|'http'} proof
 * @property {string} [signature] body text of the "not found" page (http proof)
 */

/** @type {TakeoverProvider[]} */
export const TAKEOVER_PROVIDERS = Object.freeze([
    ...[
        'azurewebsites.net', 'cloudapp.net', 'cloudapp.azure.com', 'blob.core.windows.net', 'azure-api.net',
        'azurehdinsight.net', 'azureedge.net', 'azurecontainer.io', 'database.windows.net', 'azuredatalakestore.net',
        'search.windows.net', 'azurecr.io', 'redis.cache.windows.net', 'servicebus.windows.net', 'visualstudio.com',
    ].map(suffix => ({ service: 'Microsoft Azure', suffix, proof: 'nxdomain' })),
    { service: 'AWS Elastic Beanstalk', suffix: 'elasticbeanstalk.com', proof: 'nxdomain' },
    {
        service: 'Amazon S3',
        suffix: 's3.amazonaws.com',
        pattern: /(^|\.)s3[.-](website[.-])?[a-z0-9-]+\.amazonaws\.com$/,
        proof: 'http',
        signature: 'The specified bucket does not exist',
    },
    { service: 'Bitbucket', suffix: 'bitbucket.io', proof: 'http', signature: 'Repository not found' },
    { service: 'Help Scout', suffix: 'helpscoutdocs.com', proof: 'http', signature: 'No settings were found for this company' },
    { service: 'Surge', suffix: 'surge.sh', proof: 'http', signature: 'project not found' },
]);
