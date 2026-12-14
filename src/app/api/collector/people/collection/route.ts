import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import {
	COLLECTION_DIMENSIONS,
	MAX_PERSON_NAME,
	allowedLevels,
	resolveCollection,
	validateOverride,
} from "@/lib/platform/collector/collection-levels";
import {
	clearPersonOverride,
	getPersonOverride,
	savePersonOverride,
} from "@/lib/platform/collector/overrides";
import { getCollectorPolicy, levelsOf } from "@/lib/platform/collector/policy";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// One person's collection, narrowed below the organisation's policy.
//
// GET    ?user=<name>  what applies to them, and what they may be set to
// PUT    { user, browsing?, network?, contentCapture? }  narrow them
// DELETE ?user=<name>  follow the organisation again
//
// Changing it needs the same permission as changing the organisation's
// policy. A level above the organisation's is refused with 400; there is no
// request that raises a person above it.

function personFrom(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const name = value.trim();
	if (!name || name.length > MAX_PERSON_NAME) return null;
	return name;
}

function queryUser(request: Request): string | null {
	try {
		return personFrom(new URL(request.url).searchParams.get("user"));
	} catch {
		return null;
	}
}

async function describe(databaseConfigId: string, user: string) {
	const [policy, current] = await Promise.all([getCollectorPolicy(databaseConfigId), getPersonOverride(databaseConfigId, user)]);
	const org = levelsOf(policy);
	const override = current?.override ?? {};
	return {
		user,
		organisation: org,
		override,
		effective: resolveCollection(org, [override]),
		allowed: Object.fromEntries(COLLECTION_DIMENSIONS.map((dimension) => [dimension, allowedLevels(dimension, org[dimension])])),
		updatedAt: current?.updatedAt,
	};
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const user = queryUser(request);
	if (!user) return Response.json({ err: m.COLLECTOR_PERSON_INVALID }, { status: 400 });
	const [err, view] = await asaw(describe(session.databaseConfigId, user));
	if (err || !view) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	return Response.json(view);
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const user = personFrom((body as Record<string, unknown>).user);
	if (!user) return Response.json({ err: m.COLLECTOR_PERSON_INVALID }, { status: 400 });

	const [readErr, before] = await asaw(describe(session.databaseConfigId, user));
	if (readErr || !before) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });

	// Checked against the organisation's level as it is now. Reads clamp to it
	// again, so a later organisation downgrade still applies.
	const checked = validateOverride(body, before.organisation);
	if (!checked.ok) {
		return Response.json(
			{
				err: checked.reason === "raises" ? m.COLLECTOR_PERSON_OVERRIDE_RAISES : m.COLLECTOR_PERSON_OVERRIDE_INVALID,
				dimension: checked.dimension,
			},
			{ status: 400 }
		);
	}

	const [saveErr] = await asaw(savePersonOverride(session.databaseConfigId, user, checked.override, session.userId));
	if (saveErr) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	const [, after] = await asaw(describe(session.databaseConfigId, user));

	// Who narrowed whom, from what to what. Levels only: nothing here is
	// personal data beyond the account name the change is about.
	await recordAuditEvent({
		action: "collector.person_collection.update",
		category: "change",
		targetType: "person",
		targetId: user,
		metadata: {
			tenantId: session.databaseConfigId,
			person: user,
			organisation: before.organisation,
			before: { override: before.override, effective: before.effective },
			after: { override: checked.override, effective: resolveCollection(before.organisation, [checked.override]) },
		},
	}).catch(() => undefined);

	return Response.json(after ?? { ...before, override: checked.override });
}

async function DELETEHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const user = queryUser(request);
	if (!user) return Response.json({ err: m.COLLECTOR_PERSON_INVALID }, { status: 400 });

	const [readErr, before] = await asaw(describe(session.databaseConfigId, user));
	if (readErr || !before) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	const [err] = await asaw(clearPersonOverride(session.databaseConfigId, user));
	if (err) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });

	await recordAuditEvent({
		action: "collector.person_collection.delete",
		category: "change",
		targetType: "person",
		targetId: user,
		metadata: {
			tenantId: session.databaseConfigId,
			person: user,
			organisation: before.organisation,
			before: { override: before.override, effective: before.effective },
			after: { override: {}, effective: before.organisation },
		},
	}).catch(() => undefined);

	return Response.json({ ...before, override: {}, effective: before.organisation, updatedAt: undefined });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.policy", PUTHandler));
export const DELETE = withAudit(withCurrentOrganisationPermission("collector.policy", DELETEHandler));
