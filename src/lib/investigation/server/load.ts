import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AlertError, alertScope } from "@/lib/alerts/scope";
import { alertKind } from "@/lib/alerts/kinds";
import { toAlertView } from "@/lib/alerts/service";
import type { AlertView } from "@/lib/alerts/shared";
import { incidentDetail } from "@/lib/incidents/store";
import { managedCaller } from "@/lib/managed/route";
import { findingOf } from "@/lib/managed/findings";
import { listActions } from "@/lib/managed/actions";
import { caseInvestigationView } from "@/lib/platform/analyst/case-investigation/view";
import { attackStoryView } from "@/lib/platform/analyst/case-investigation/attack-story/view";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { getCase } from "@/lib/platform/cases/records";
import { isCaseId } from "@/lib/platform/cases/input";
import { caseHref } from "@/lib/platform/cases/types";
import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { userNames } from "@/lib/platform/governance/user-names";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { capturePolicyFor } from "@/lib/platform/capture/store";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { allows, allowsOrganisationWide, currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { readSecurityEvent, readSecurityEventReplay } from "@/lib/security/event-replay/read";
import { parseSecurityEventQuery, type SecurityEventSource } from "@/lib/security/event-replay/shared";
import { consoleLog } from "@/utils/log";
import { buildAlertInvestigation, type BuiltInvestigation } from "../builders/alert";
import { buildCaseInvestigation } from "../builders/case";
import { buildDetectionInvestigation, detectionRecordId } from "../builders/detection";
import { buildIncidentInvestigation } from "../builders/incident";
import { buildManagedFindingInvestigation } from "../builders/managed-finding";
import { isRecordId, type InvestigationAdvisory, type InvestigationBundle } from "../shared";
import { parseEditInput, type InvestigationSource } from "../template";
import { auditEdit, auditTimeline, EDIT_AUDIT_ACTION } from "./audit";
import { readEdits, saveEdit, type EditScope } from "./edits";

// SHIELD: investigation detail pages — what /api/investigation/<source>/<id>
// reads and changes. Each source is read the way its own routes read it, in
// the caller's own scope: alerts and incidents in their organization and
// project (lib/alerts/scope.ts), cases and detection events in their
// environment, managed findings in their organization. A record from
// elsewhere is not found. Each route checks the record type's own read
// permission first (withRouteAccess); editing needs its manage permission,
// and a provider's staff member never edits (lib/managed/access.ts refuses
// their PUT before it gets here; this refuses it again).

const NO_STORE = { "Cache-Control": "private, no-store" };

/** What a source's loader found: the built investigation, where its edits live, and what the caller may do. */
type Loaded = {
	built: BuiltInvestigation;
	scope: EditScope;
	recordId: string;
	canEdit: boolean;
	provider: boolean;
	advisory: InvestigationAdvisory | null;
	record?: unknown;
};

/** Where a record's edits live and whether the caller may make them: what PUT needs, without building the investigation. */
type EditTarget = Pick<Loaded, "scope" | "recordId" | "canEdit">;

class LoadError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

const isProvider = (principal: Principal | null) => !!principal?.provider;

function failure(err: unknown): Response {
	if (err instanceof LoadError || err instanceof AlertError || err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	consoleLog(`Investigation read failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().INVT_LOAD_FAILED }, { status: 500, headers: NO_STORE });
}

// ---------------------------------------------------------------- alerts and incidents

async function locateAlert(request: Request, id: string) {
	const m = getMessage();
	if (!isRecordId(id)) throw new LoadError(m.INVT_NOT_FOUND, 404);
	const scope = await alertScope(request);
	const row = await prisma.alertEvent.findFirst({
		where: { id, organisationId: scope.organisationId, OR: [{ projectId: scope.projectId }, { projectId: null }] },
		include: { deliveries: { select: { id: true, status: true, action: true, sentAt: true, createdAt: true, channel: { select: { name: true, type: true } } }, orderBy: { createdAt: "asc" }, take: 100 } },
	});
	if (!row) throw new LoadError(m.INVT_NOT_FOUND, 404);
	return { scope, row };
}

async function loadAlert(request: Request, id: string): Promise<Loaded> {
	const { scope, row } = await locateAlert(request, id);
	const principal = await currentPrincipal(request);
	const alert = toAlertView(row);
	const kind = alertKind(row.kind);
	const audit = await auditTimeline(scope.organisationId, [row.id]);
	const built = buildAlertInvestigation({
		alert,
		kind: kind ? { description: kind.description, source: kind.source } : null,
		deliveries: row.deliveries.map((d) => ({ id: d.id, channelName: d.channel?.name ?? null, channelType: d.channel?.type ?? null, action: d.action, status: d.status, at: (d.sentAt ?? d.createdAt).toISOString() })),
		audit,
		analystFindingId: row.analystFindingId,
	});
	return {
		built,
		scope: { organisationId: scope.organisationId, projectId: row.projectId },
		recordId: row.id,
		canEdit: scope.canManage && !isProvider(principal),
		provider: isProvider(principal),
		advisory: row.analystFindingId
			? { status: "done", title: null, summary: null, href: `/analyst/findings?finding=${encodeURIComponent(row.analystFindingId)}`, runUrl: null, finishedAt: null }
			: null,
		record: { alert, canManage: scope.canManage && !isProvider(principal) } satisfies { alert: AlertView; canManage: boolean },
	};
}

async function loadIncident(request: Request, id: string): Promise<Loaded> {
	const m = getMessage();
	if (!isRecordId(id)) throw new LoadError(m.INVT_NOT_FOUND, 404);
	const scope = await alertScope(request);
	const principal = await currentPrincipal(request);
	const incident = await incidentDetail(scope, id);
	const rows = incident.alerts.length
		? await prisma.alertEvent.findMany({ where: { id: { in: incident.alerts.map((a) => a.id) }, organisationId: scope.organisationId }, select: { id: true, attributes: true } })
		: [];
	const attributes = Object.fromEntries(rows.map((r) => [r.id, (r.attributes && typeof r.attributes === "object" && !Array.isArray(r.attributes) ? r.attributes : {}) as Record<string, unknown>]));
	const audit = await auditTimeline(scope.organisationId, [incident.id], { actions: [EDIT_AUDIT_ACTION] });
	return {
		built: buildIncidentInvestigation({ incident, attributes, audit }),
		scope: { organisationId: scope.organisationId, projectId: scope.projectId },
		recordId: incident.id,
		canEdit: scope.canManage && !isProvider(principal),
		provider: isProvider(principal),
		advisory: null,
	};
}

// ---------------------------------------------------------------- cases

async function loadCase(request: Request, id: string): Promise<Loaded> {
	const m = getMessage();
	if (!isCaseId(id)) throw new LoadError(m.INVT_NOT_FOUND, 404);
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) throw new LoadError(m.NOT_ORGANISATION_MEMBER, 403);
	const [denied, session] = await requireCollectorSession();
	if (denied) throw new LoadError((await denied.json().catch(() => ({})))?.err || m.INVT_LOAD_FAILED, denied.status);
	const found = await getCase(session.databaseConfigId, id);
	if (!found) throw new LoadError(m.INVT_NOT_FOUND, 404);
	const manage = allows(principal.permissions, "cases.manage") && !isProvider(principal);
	const [names, story, ai, audit] = await Promise.all([
		userNames([found.assigneeUserId, found.createdByUserId, ...found.events.map((e) => e.actorUserId)], { auditor: !!principal.auditor }),
		attackStoryView(session.databaseConfigId, id, { clientIps: await canSeeClientIps(request), canBuild: manage, canAct: manage && allows(principal.permissions, "collector.manage") }).catch(() => null),
		caseInvestigationView(session.databaseConfigId, id).catch(() => null),
		auditTimeline(principal.organisationId, [id], { actions: [EDIT_AUDIT_ACTION] }),
	]);
	const advisory: InvestigationAdvisory | null = ai
		? {
				status: ai.status,
				title: ai.finding?.title ?? null,
				summary: ai.finding?.summary ?? null,
				href: caseHref(id),
				runUrl: manage && !found.closedAt ? `/api/cases/${encodeURIComponent(id)}/investigation` : null,
				finishedAt: ai.finishedAt,
			}
		: null;
	return {
		built: buildCaseInvestigation({ case: found, names, story, audit }),
		scope: { organisationId: principal.organisationId, databaseConfigId: session.databaseConfigId },
		recordId: id,
		canEdit: manage,
		provider: isProvider(principal),
		advisory,
	};
}

// ---------------------------------------------------------------- detection events

const EDGE_READ = "compliance.dataprotection.view";
/** The permission each detection source is read under (as /api/app-security/events/[id]). */
export const DETECTION_READ: Record<SecurityEventSource, string> = { rasp: EDGE_READ, ai_security: "ai_security.read", waf: EDGE_READ };

async function loadDetection(request: Request, id: string): Promise<Loaded> {
	const m = getMessage();
	const query = parseSecurityEventQuery(id, new URL(request.url).searchParams);
	if (!query) throw new LoadError(m.SECURITY_EVENT_INVALID, 400);
	const scope = await policyScope(request);
	const principal = await currentPrincipal(request);
	const permissions = principal?.permissions ?? new Set<string>();
	const [clientIps, policy, capture] = await Promise.all([canSeeClientIps(request), contentPolicyFor(scope.databaseConfigId), capturePolicyFor(scope.databaseConfigId)]);
	const data = await readSecurityEventReplay(scope.databaseConfigId, query, {
		edge: allows(permissions, EDGE_READ),
		spans: allows(permissions, "traces.read"),
		clientIps,
		storesContent: policy.settings.storeContent === true,
		capturesContent: capture.settings.mode !== "off",
		logs: allows(permissions, "logs.read"),
	});
	if (!data) throw new LoadError(m.SECURITY_EVENT_NOT_FOUND, 404);
	const recordId = detectionRecordId(data);
	const audit = await auditTimeline(scope.organisationId, [recordId], { actions: [EDIT_AUDIT_ACTION] });
	return {
		built: buildDetectionInvestigation(data, audit),
		scope: { organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId },
		recordId,
		canEdit: allows(permissions, "cases.manage") && !isProvider(principal),
		provider: isProvider(principal),
		advisory: null,
		record: data,
	};
}

/** A detection event's edits: the event read on its own (one bounded query), not its whole replay. */
async function detectionEditTarget(request: Request, id: string): Promise<EditTarget> {
	const m = getMessage();
	const query = parseSecurityEventQuery(id, new URL(request.url).searchParams);
	if (!query) throw new LoadError(m.SECURITY_EVENT_INVALID, 400);
	const principal = await currentPrincipal(request);
	const permissions = principal?.permissions ?? new Set<string>();
	if (!allows(permissions, DETECTION_READ[query.source])) throw new LoadError(m.INVT_EDIT_NOT_ALLOWED, 403);
	const scope = await policyScope(request);
	const event = await readSecurityEvent(scope.databaseConfigId, query, false);
	if (!event) throw new LoadError(m.SECURITY_EVENT_NOT_FOUND, 404);
	return {
		scope: { organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId },
		recordId: detectionRecordId({ event }),
		canEdit: allows(permissions, "cases.manage") && !isProvider(principal),
	};
}

// ---------------------------------------------------------------- managed findings (the customer's view)

async function loadManagedFinding(request: Request, id: string): Promise<Loaded> {
	const m = getMessage();
	if (!isRecordId(id)) throw new LoadError(m.INVT_NOT_FOUND, 404);
	const [denied, caller] = await managedCaller(request);
	if (denied) throw new LoadError((await denied.json().catch(() => ({})))?.err || m.INVT_LOAD_FAILED, denied.status);
	const finding = await findingOf(caller.organisationId, id);
	if (!finding) throw new LoadError(m.INVT_NOT_FOUND, 404);
	const [actions, audit] = await Promise.all([listActions(caller.organisationId, { findingId: finding.id }).catch(() => []), auditTimeline(caller.organisationId, [finding.id])]);
	return {
		built: buildManagedFindingInvestigation({ finding, actions, audit }),
		scope: { organisationId: caller.organisationId },
		recordId: finding.id,
		canEdit: !caller.provider && allowsOrganisationWide(caller, "managed_findings.manage"),
		provider: !!caller.provider,
		advisory: null,
	};
}

const LOADERS: Record<InvestigationSource, (request: Request, id: string) => Promise<Loaded>> = {
	alert: loadAlert,
	incident: loadIncident,
	case: loadCase,
	detection: loadDetection,
	managed_finding: loadManagedFinding,
};

const EDIT_TARGETS: Record<InvestigationSource, (request: Request, id: string) => Promise<EditTarget>> = {
	alert: loadAlert,
	incident: loadIncident,
	case: loadCase,
	detection: detectionEditTarget,
	managed_finding: loadManagedFinding,
};

/** GET: the record's investigation, with the analysts' edits in place. */
export async function investigationResponse(source: InvestigationSource, request: Request, id: string): Promise<Response> {
	try {
		const loaded = await LOADERS[source](request, id);
		const edits = await readEdits(loaded.scope, source, loaded.recordId);
		// The generated template and the edits travel apart: the page applies them (template.ts applyEdits), and after an edit only the edits change.
		const bundle: InvestigationBundle = {
			source,
			id,
			...loaded.built,
			edits,
			advisory: loaded.advisory,
			canEdit: loaded.canEdit,
			viewer: { provider: loaded.provider },
			...(loaded.record !== undefined ? { record: loaded.record } : {}),
		};
		return Response.json({ data: bundle }, { headers: NO_STORE });
	} catch (err) {
		return failure(err);
	}
}

/** PUT { field, value }: saves (or, with an empty value, clears) one section's edit. */
export async function investigationEditResponse(source: InvestigationSource, request: Request, id: string, body: unknown): Promise<Response> {
	const m = getMessage();
	const [code, input] = parseEditInput(body);
	if (code || !input) return Response.json({ err: code === "too_long" ? m.INVT_EDIT_TOO_LONG : m.INVT_EDIT_INVALID }, { status: 400, headers: NO_STORE });
	try {
		const principal = await currentPrincipal(request);
		if (!principal || isProvider(principal)) return Response.json({ err: m.INVT_EDIT_NOT_ALLOWED }, { status: 403, headers: NO_STORE });
		const loaded = await EDIT_TARGETS[source](request, id);
		if (!loaded.canEdit) return Response.json({ err: m.INVT_EDIT_NOT_ALLOWED }, { status: 403, headers: NO_STORE });
		const saved = await saveEdit(loaded.scope, source, loaded.recordId, input, principal.userId);
		if (saved.changed) await auditEdit(source, loaded.recordId, input.field, saved.cleared, loaded.scope.databaseConfigId);
		const edits = await readEdits(loaded.scope, source, loaded.recordId);
		return Response.json({ data: { edits, changed: saved.changed } }, { headers: NO_STORE });
	} catch (err) {
		return failure(err);
	}
}
