import getMessage from "@/constants/messages";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import {
	ideExtensionsPolicy,
	vscodeMacosPlist,
	vscodeSettingsJson,
	vscodeWindowsRegFile,
} from "@/lib/platform/collector/ide-policy";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// GET /api/collector/ide-policy
//
// SHIELD: VS Code's `extensions.allowed` policy for the signed-in user's
// current environment, from its effective AI tools policy (see
// lib/platform/collector/ide-policy.ts), in the forms device management
// takes. Read-only: what is blocked is edited in Compliance → Policies.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [err, policy] = await asaw(getCollectorPolicy(session.databaseConfigId));
	if (err || !policy) return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	const ide = ideExtensionsPolicy(policy.aiTools || {});
	return Response.json({
		allowed: ide.allowed,
		decisions: ide.decisions,
		settingsJson: vscodeSettingsJson(ide),
		windowsReg: vscodeWindowsRegFile(ide),
		macosPlist: vscodeMacosPlist(ide),
	});
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
