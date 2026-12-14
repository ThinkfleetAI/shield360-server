// SHIELD: investigation detail pages — what a detail page reads in one
// request (GET /api/investigation/<source>/<id>), and where each record's
// detail page lives. Pure and client-safe.

import type { EvidenceSet } from "./evidence";
import type { InvestigationSource, InvestigationTemplate, Severity, TemplateEdits } from "./template";
import type { TimelineEntry } from "./timeline";

export type FactTone = "danger" | "warn" | "ok" | "neutral";

/** One fact in the header above the tabs. */
export type KeyFact = { key: string; label: string; value: string; tone?: FactTone; href?: string | null; mono?: boolean; time?: boolean };

/**
 * The AI investigator's advisory view of the record, when the record type has
 * one (cases: lib/platform/analyst/case-investigation; alerts: the analyst's
 * finding). Advisory only: it never changes the template; an analyst who
 * agrees edits the sections.
 */
export type InvestigationAdvisory = {
	status: string;
	title: string | null;
	summary: string | null;
	/** Where the investigator's full answer opens. */
	href: string | null;
	/** The existing route that runs the investigator (POST), when the caller may run it. */
	runUrl: string | null;
	finishedAt: string | null;
};

export type InvestigationBundle = {
	source: InvestigationSource;
	/** The record's id as the API addresses it. */
	id: string;
	title: string;
	severity: Severity;
	status: { label: string; tone: FactTone };
	facts: KeyFact[];
	/** The generated template; the page shows it with `edits` applied (template.ts applyEdits). */
	template: InvestigationTemplate;
	edits: TemplateEdits;
	timeline: TimelineEntry[];
	evidence: EvidenceSet;
	advisory: InvestigationAdvisory | null;
	/** May edit the template (the record type's own manage permission; never a provider's session). */
	canEdit: boolean;
	/** Presentation only: a provider's staff member is reading (no export offered). */
	viewer: { provider: boolean };
	/** The record's place in its list, where the existing screens act on it. */
	listHref: string;
	/** Source-specific data the page renders beside the template (the detection's replay; the alert's view). */
	record?: unknown;
};

export const INVESTIGATION_API = "/api/investigation";

/** The API address of one record's investigation; `query` carries a detection's lookup hints (source, app, at). */
export function investigationApiPath(source: InvestigationSource, id: string, query = ""): string {
	const rest = query.replace(/^\?/, "");
	return `${INVESTIGATION_API}/${source}/${encodeURIComponent(id)}${rest ? `?${rest}` : ""}`;
}

/** Where one record's template edits are saved (PUT { field, value }). */
export function investigationEditsPath(source: InvestigationSource, id: string, query = ""): string {
	const rest = query.replace(/^\?/, "");
	return `${INVESTIGATION_API}/${source}/${encodeURIComponent(id)}/edits${rest ? `?${rest}` : ""}`;
}

export const ALERT_DETAIL_PATH = "/alerts/alert";
export const INCIDENT_DETAIL_PATH = "/alerts/incidents";
export const CASE_DETAIL_PATH = "/cases";
export const MANAGED_FINDING_DETAIL_PATH = "/alerts/findings";

/** Detail pages of the record types addressed by id alone (a detection event's is securityEventHref). */
export const alertDetailHref = (id: string) => `${ALERT_DETAIL_PATH}/${encodeURIComponent(id)}`;
export const incidentDetailHref = (id: string) => `${INCIDENT_DETAIL_PATH}/${encodeURIComponent(id)}`;
export const caseDetailHref = (id: string) => `${CASE_DETAIL_PATH}/${encodeURIComponent(id)}`;
export const managedFindingDetailHref = (id: string) => `${MANAGED_FINDING_DETAIL_PATH}/${encodeURIComponent(id)}`;

/** Ids the detail routes accept before anything is read: cuids and the like. A detection's event id is checked by its own parser. */
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isRecordId = (v: unknown): v is string => typeof v === "string" && RECORD_ID.test(v);

/** The Details / Timeline / Evidence tabs, and the ?tab= that opens each. */
export const DETAIL_TABS = ["details", "timeline", "evidence"] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];
export const detailTabOf = (raw: string | null | undefined): DetailTab => ((DETAIL_TABS as readonly string[]).includes(raw ?? "") ? (raw as DetailTab) : "details");
