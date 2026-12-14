import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { allowsOrganisationWide } from "@/lib/rbac/permissions";
import { entitled } from "@/lib/rbac/entitlements";
import {
	exceptionsAreMembers,
	freezeView,
	getChangeControl,
	parseChangeControlInput,
	saveChangeControl,
} from "@/lib/platform/change-control/settings";
import { APPROVE_ACCESS, pendingCount } from "@/lib/platform/change-control/store";
import { answer, readObjectBody, viewerOf, type Viewer } from "@/lib/platform/change-control/routes";

export const dynamic = "force-dynamic";

// SHIELD: change control — the caller's organisation's settings for policy
// and detection-rule changes.
//
//   GET { settings, freeze, pendingCount, canManage, canApprove, members? }
//   PUT { requireApproval?, commentMode?, freeze? }  any of them
//
// Reading needs View agent policies; changing needs Manage the organisation,
// both from the organisation role (the settings are the organisation's).
// Requiring approval or starting a freeze needs a plan that includes change
// control (always, self-hosted). `members` (for choosing who a freeze does not
// stop) only for those who may change the settings.

const MANAGE_ACCESS = "organisation.manage";
const FEATURE = "policy_change_control";

async function view(viewer: Viewer) {
	const settings = await getChangeControl(viewer.organisationId);
	const canManage = allowsOrganisationWide(viewer, MANAGE_ACCESS);
	const members = canManage
		? (
				await prisma.organisationUser.findMany({
					where: { organisationId: viewer.organisationId },
					select: { userId: true, user: { select: { email: true, name: true } } },
					orderBy: { createdAt: "asc" },
					take: 500,
				})
			).map((member) => ({ userId: member.userId, email: member.user?.email ?? null, name: member.user?.name ?? null }))
		: undefined;
	return {
		settings,
		freeze: freezeView(settings.freeze, viewer.userId),
		pendingCount: await pendingCount(viewer),
		canManage,
		canApprove: viewer.kind === "user" && allowsOrganisationWide(viewer, APPROVE_ACCESS),
		...(members ? { members } : {}),
	};
}

async function GETHandler(request: Request) {
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer(() => view(viewer));
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, input] = parseChangeControlInput(body);
	if (invalid || !input) return Response.json({ err: invalid || m.MALFORMED_INPUTS }, { status: 400 });
	return answer(async () => {
		// Turning protection on is what the plan sells; turning it off never needs one.
		if (input.requireApproval === true || input.freeze?.enabled === true) {
			const unentitled = await entitled(FEATURE, request);
			if (unentitled) return unentitled;
		}
		if (input.freeze && !(await exceptionsAreMembers(viewer.organisationId, input.freeze.exceptionUserIds))) {
			return Response.json({ err: m.CHANGE_CONTROL_INVALID_EXCEPTIONS }, { status: 400 });
		}
		const before = await getChangeControl(viewer.organisationId);
		const after = await saveChangeControl(viewer.organisationId, input, viewer.userId);
		if (before.requireApproval !== after.requireApproval || before.commentMode !== after.commentMode) {
			await recordAuditEvent({
				action: "change-control.settings.update",
				category: "change",
				targetType: "organisation",
				targetId: viewer.organisationId,
				metadata: {
					organisationId: viewer.organisationId,
					requireApproval: { before: before.requireApproval, after: after.requireApproval },
					commentMode: { before: before.commentMode, after: after.commentMode },
				},
			}).catch(() => undefined);
		}
		if (input.freeze && JSON.stringify(before.freeze) !== JSON.stringify(after.freeze)) {
			await recordAuditEvent({
				action: `change-control.freeze.${after.freeze.enabled ? (before.freeze.enabled ? "update" : "start") : "end"}`,
				category: "change",
				targetType: "organisation",
				targetId: viewer.organisationId,
				metadata: {
					organisationId: viewer.organisationId,
					startsAt: after.freeze.startsAt ?? undefined,
					endsAt: after.freeze.endsAt ?? undefined,
					// The reason is shown in the banner; the record says only that there is one.
					hasReason: !!after.freeze.reason,
					exceptions: after.freeze.exceptionUserIds.length,
				},
			}).catch(() => undefined);
		}
		return view(viewer);
	});
}

export const GET = withRouteAccess("policies.read", GETHandler, { organisationWide: true });
export const PUT = withRouteAccess(MANAGE_ACCESS, withAudit(PUTHandler), { organisationWide: true });
