import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { freezeView, getChangeControl } from "@/lib/platform/change-control/settings";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { readExposureDetail, readExposuresWithLayers } from "@/lib/security/patch-feed/exposure-read";
import { planAutoProtect } from "@/lib/security/patch-feed/auto-protect";
// SHIELD: virtual patching — effectiveness: attempts per protection over 7 and 30 days.
import { readAttempts } from "@/lib/security/patch-feed/effectiveness-read";
import { getAutoPatch, getAutoPromote } from "@/lib/security/rasp/defaults";
// SHIELD: virtual patching — automatic promotion, what it did.
import { readPromotionView } from "@/lib/security/patch-feed/promote-read";
import { consoleLog } from "@/utils/log";
// SHIELD: virtual patching — verification: each protection's Verified / Failed / Unverified, and the Verify action's hosts.
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { readVerifications, verifyTargets } from "@/lib/red-team/cve/store";

export const dynamic = "force-dynamic";

// SHIELD: virtual patching — Security → Application security → Known CVEs.
//
// GET /api/security/virtual-patching — every known CVE (the advisories of the
//   CVE protection catalog) that applies to a package version an app of the
//   current environment reported in the last 30 days: the affected apps and
//   versions, the fixed versions, the Edge and SDK virtual patches and what
//   each does for each app now, and whether the exposure is resolved.
//   SHIELD: virtual patching — and automatic protection: its mode, how many
//   protections the next run would switch on, and which affected apps it
//   cannot protect because Edge or the SDK is missing (auto-protect.ts).
//   SHIELD: virtual patching — and `attempts`: each protection's monitored and
//   blocked attempts over 7 and 30 days (effectiveness.ts; null: unavailable).
//   SHIELD: virtual patching — and `verification`: each protection's
//   verification (verified, failed or unverified, and why), the runs pending,
//   whether the caller may run one (red_team.run) and, if so, the verified
//   hosts to run it against (null: unavailable).
// GET /api/security/virtual-patching?advisory=<id> — one of them with its
//   rules and their recent matches (404 when it affects nothing here).
//
// Reading needs the same permission as the RASP report and settings reads.
// The environment is always the caller's current one, checked to belong to
// their organization (policyScope); an id in the request is ignored. The
// answer says whether the caller may change protection (presentation only;
// the protect route checks again) and whether a change freeze stops them.

const NO_STORE = { "Cache-Control": "private, no-store" };
const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;

async function GETHandler(request: Request) {
	const m = getMessage();
	const advisory = new URL(request.url).searchParams.get("advisory");
	if (advisory !== null && !ADVISORY_ID.test(advisory)) return Response.json({ err: m.KCVE_INPUT_ERRORS.advisory }, { status: 400, headers: NO_STORE });
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		throw err;
	}
	try {
		const control = await getChangeControl(scope.organisationId);
		const access = { canManage: scope.canManage, canManageEdge: scope.canManageEdge && scope.canManage, freeze: freezeView(control.freeze, scope.userId), commentMode: control.commentMode, requireApproval: control.requireApproval };
		if (advisory !== null) {
			const detail = await readExposureDetail(scope.databaseConfigId, advisory);
			if (!detail) return Response.json({ err: m.KCVE_NOT_AFFECTED }, { status: 404, headers: NO_STORE });
			return Response.json({ data: { ...detail, ...access } }, { headers: NO_STORE });
		}
		const [{ list, layers }, autoPatch, attempts, autoPromote, promotion] = await Promise.all([
			readExposuresWithLayers(scope.databaseConfigId),
			getAutoPatch(scope.databaseConfigId),
			// SHIELD: null when the stored counts cannot be read; the list still shows.
			readAttempts(scope.databaseConfigId).catch(() => null),
			getAutoPromote(scope.databaseConfigId),
			readPromotionView(scope.databaseConfigId).catch(() => ({ promoted: 0, demoted: 0 })),
		]);
		const plan = planAutoProtect(list.exposures, layers.appRoutes, Number.MAX_SAFE_INTEGER);
		const auto = { mode: autoPatch.mode, pending: plan.items.length, missing: plan.missing };
		const promote = { mode: autoPromote.mode, ...promotion };
		const verification = await readVerificationView(request, scope, list.exposures);
		return Response.json({ data: { ...list, auto, promote, attempts, verification, ...access } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Known CVEs read failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_READ_FAILED }, { status: 500, headers: NO_STORE });
	}
}

/** SHIELD: virtual patching — null when it cannot be read; the list still shows. */
async function readVerificationView(request: Request, scope: { organisationId: string; projectId: string; databaseConfigId: string }, exposures: Parameters<typeof readVerifications>[1]) {
	try {
		const principal = await currentPrincipal(request);
		const canVerify = !!principal && allows(principal.permissions, "red_team.run");
		const [read, targets] = await Promise.all([readVerifications(scope.databaseConfigId, exposures), canVerify ? verifyTargets(scope) : Promise.resolve([])]);
		return { ...read, canVerify, targets };
	} catch (err) {
		consoleLog(`Known CVEs verification read failed: ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
