import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { createFinding, listFindings } from "@/lib/managed/findings";
import { FINDING_CATEGORIES, FINDING_SEVERITIES, FINDING_STATUSES, parseFindingInput, type FindingStatus } from "@/lib/managed/policy";
import { managedCaller, managedFailure } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: managed services.
//
// GET  /api/managed/findings?status=open&sort=due|newest
//   What the organisation's monitoring provider reported, newest first.
//   Read by the organisation's own people and by the provider's staff.
// POST /api/managed/findings
//   { severity, category, title, summary, recommendation?, databaseConfigId?,
//     refs?: { alerts, cases, analystFindings }, externalId? } — a provider's
//   staff member, under a current grant, reports a finding. Nobody else may:
//   an organisation's own people raise cases, not provider findings.

async function GETHandler(request: Request) {
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	const status = new URL(request.url).searchParams.get("status");
	const wanted = status && (FINDING_STATUSES as readonly string[]).includes(status) ? (status as FindingStatus) : null;
	try {
		// SHIELD: managed tiers — the provider works in due order (soonest response due first); ?sort=due|newest overrides.
		const sortParam = new URL(request.url).searchParams.get("sort");
		const sort = sortParam === "due" || sortParam === "newest" ? sortParam : caller.provider ? "due" : "newest";
		const findings = await listFindings(caller.organisationId, wanted, { sort });
		return Response.json({
			data: {
				findings,
				severities: FINDING_SEVERITIES,
				categories: FINDING_CATEGORIES,
				statuses: FINDING_STATUSES,
				canReport: !!caller.provider && !caller.provider.ended,
				sort,
			},
		});
	} catch (err) {
		return managedFailure(err, "Provider findings could not be listed");
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseFindingInput(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	// The permission alone is not enough: an owner's "everything" covers it,
	// and a finding is only ever a provider's.
	if (!caller.provider || caller.provider.ended || !caller.provider.key) {
		return Response.json({ err: m.MANAGED_FINDING_PROVIDER_ONLY }, { status: 403 });
	}
	try {
		const { getCurrentUser } = await import("@/lib/session");
		const user = await getCurrentUser();
		const name = user?.name?.trim() || user?.email || m.MANAGED_FINDING_UNNAMED_AUTHOR;
		const { finding, created } = await createFinding(caller.organisationId, { userId: caller.userId, name, providerKey: caller.provider.key }, input);
		if (created) {
			await recordAuditEvent({
				action: "managed.finding.create",
				category: "change",
				targetType: "managed_finding",
				targetId: finding.id,
				metadata: { severity: finding.severity, category: finding.category, provider: finding.providerKey },
			});
		}
		return Response.json({ data: finding }, { status: created ? 201 : 200 });
	} catch (err) {
		return managedFailure(err, "Provider finding could not be created");
	}
}

export const GET = withRouteAccess("managed_findings.read", GETHandler, { organisationWide: true });
export const POST = withRouteAccess("managed_findings.create", POSTHandler, { organisationWide: true });
