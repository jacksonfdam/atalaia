import { normalizeDorkCategory, DorkCategory } from '../enums/DorkCategory.js';

/**
 * One catalog dork: a Google Hacking Database (or collection) query the operator
 * can browse, render into a recon checklist, or run against a search provider.
 *
 * `dork` is kept verbatim as published — standalone, not domain-parameterized.
 * Scoping to the operator's domain (`site:<domain> <dork>`) is applied at build
 * time by the application layer, never stored here, so one template serves every
 * monitored domain.
 */
class DorkTemplate {
    constructor({
        id = null,
        source,
        externalId,
        category,
        title = null,
        dork,
        description = null,
        remediation = null,
        severityHint = null,
        tags = [],
        enabled = true,
        target = 'domain',
        lastScannedAt = null,
        createdAt = null,
        updatedAt = null,
    }) {
        this.id = id;
        this.source = source;
        this.externalId = externalId;
        // Rejecting is the store's job; the entity keeps a normalized category or
        // falls back to OTHER, so an unmapped category is still browsable.
        this.category = normalizeDorkCategory(category) ?? DorkCategory.OTHER;
        this.title = title;
        this.dork = dork;
        this.description = description;
        // How to fix what this dork finds; plain text, shown with every hit.
        this.remediation = remediation;
        this.severityHint = severityHint;
        this.tags = Array.isArray(tags) ? tags : [];
        this.enabled = enabled === true || enabled === 1;
        // 'domain': scoped with site:<domain>. 'term': {term}/{domain} placeholders.
        this.target = target === 'term' ? 'term' : 'domain';
        this.lastScannedAt = lastScannedAt;
        this.createdAt = createdAt;
        this.updatedAt = updatedAt;
    }
}

export default DorkTemplate;
