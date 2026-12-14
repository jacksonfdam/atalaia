/** Shared view types for the Recon Monitor console pages. */

export interface DorkTemplateView {
  id: number;
  source: string;
  externalId: string;
  category: string;
  title: string | null;
  dork: string;
  description: string | null;
  severityHint: string | null;
  tags: string[];
  enabled: boolean;
  lastScannedAt: string | null;
}

export interface CatalogPayload {
  templates: DorkTemplateView[];
}

export interface ChecklistItem {
  id: number;
  title: string | null;
  query: string | null;
  url: string | null;
  skipped: boolean;
  reason?: string;
}

export interface ChecklistGroup {
  category: string;
  items: ChecklistItem[];
}

export interface ChecklistPayload {
  domain: string;
  groups: ChecklistGroup[];
}
