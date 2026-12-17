import { normalizeAssetKind } from '../enums/AssetKind.js';

/**
 * An asset the operator asks the Breach Monitor to watch — a domain, an email
 * or email pattern, a username, a keyword or a password hash. Soft-deleted like
 * {@link Repository}: a removed asset keeps its row (deletedAt set) so imports
 * and re-adds never silently resurrect it.
 */
class MonitoredAsset {
    constructor({
        id = null,
        kind,
        value,
        pattern = null,
        label = null,
        enabled = true,
        reconEnabled = false,
        ownership = 'owned',
        createdAt = null,
        updatedAt = null,
        deletedAt = null,
    }) {
        this.id = id;
        // Rejecting an unknown kind is the store's job; the entity keeps the
        // normalized value or the raw one, so a bad kind surfaces loudly.
        this.kind = normalizeAssetKind(kind) ?? kind;
        this.value = value;
        this.pattern = pattern;
        this.label = label;
        this.enabled = enabled === true || enabled === 1;
        // Opt-in for term kinds to be searched by the active recon scan.
        this.reconEnabled = reconEnabled === true;
        // Whose domain this is; only meaningful for DOMAIN assets.
        this.ownership = ownership === 'third_party' ? 'third_party' : 'owned';
        this.createdAt = createdAt;
        this.updatedAt = updatedAt;
        this.deletedAt = deletedAt;
    }

    isDeleted() {
        return this.deletedAt !== null && this.deletedAt !== undefined;
    }

    isEnabled() {
        return this.enabled && !this.isDeleted();
    }
}

export default MonitoredAsset;
