import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import type { InvestigationSource } from "../template";
import type { TimelineEntry } from "../timeline";

// SHIELD: investigation detail pages — a record's entries in the audit log,
// as timeline entries: the changes people (and providers, under a grant)
// made to it. Reads of it are left out. Only the organization's own rows,
// only ones naming the record as their target.

export const EDIT_AUDIT_ACTION = "investigation.edit";
const LIMIT = 200;

/** A dotted action ("alerting.events.acknowledge.create") as words, when the messages have none for it. */
function actionWords(action: string): string {
	const known = getMessage().INVT_AUDIT_ACTIONS[action];
	if (known) return known;
	const words = action.split(".").filter((w) => !["create", "update", "delete", "api"].includes(w)).join(" ").replace(/[_-]+/g, " ").trim();
	return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}

export async function auditTimeline(organisationId: string, targetIds: string[], options: { actions?: string[] } = {}): Promise<TimelineEntry[]> {
	const ids = targetIds.filter(Boolean).slice(0, 20);
	if (!ids.length) return [];
	const m = getMessage();
	const rows = await prisma.auditEvent.findMany({
		where: { organisationId, targetId: { in: ids }, category: "change", outcome: "success", ...(options.actions ? { action: { in: options.actions } } : {}) },
		orderBy: { createdAt: "desc" },
		take: LIMIT,
		select: { id: true, action: true, actorType: true, actorEmail: true, onBehalfOf: true, metadata: true, createdAt: true },
	});
	return rows.map((r) => {
		const meta = (r.metadata && typeof r.metadata === "object" && !Array.isArray(r.metadata) ? r.metadata : {}) as Record<string, unknown>;
		const edit = r.action === EDIT_AUDIT_ACTION;
		const field = typeof meta.field === "string" ? meta.field : "";
		return {
			id: `audit:${r.id}`,
			at: r.createdAt.toISOString(),
			category: edit ? "edit" : r.action.includes("comment") || r.action.includes("note") ? "note" : r.action.includes("assign") ? "assignment" : "action",
			actor: r.onBehalfOf?.startsWith("provider:") ? { type: "provider", name: r.actorEmail } : r.actorType === "system" ? { type: "system", name: null } : { type: "person", name: r.actorEmail },
			title: edit ? (meta.cleared ? m.INVT_TIMELINE.editCleared(m.INVT_SECTION_LABELS[field as keyof typeof m.INVT_SECTION_LABELS] ?? field) : m.INVT_TIMELINE.edited(m.INVT_SECTION_LABELS[field as keyof typeof m.INVT_SECTION_LABELS] ?? field)) : actionWords(r.action),
		} satisfies TimelineEntry;
	});
}

/** Records an edit: the record, the section and whether it was cleared; never the text. */
export async function auditEdit(source: InvestigationSource, recordId: string, field: string, cleared: boolean, tenantId?: string | null): Promise<void> {
	try {
		await recordAuditEvent({ action: EDIT_AUDIT_ACTION, category: "change", targetType: source, targetId: recordId, metadata: { source, field, cleared, ...(tenantId ? { tenantId } : {}) } });
	} catch {
		// Recording never undoes the saved edit; writeAuditEvent logs its own failures.
	}
}
