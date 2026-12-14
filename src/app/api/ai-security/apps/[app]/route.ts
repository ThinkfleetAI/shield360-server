import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { changedChecks, enforcing, parseAiSecurityPolicy } from "@/lib/platform/ai-security/policy";
import { AiSecurityRouteError, aiSecurityError, appName, readBody, withAiSecurityCaller } from "@/lib/platform/ai-security/route";
import { getAppPolicy, saveAppPolicy } from "@/lib/platform/ai-security/store";
import { configSigningKeys } from "@/lib/platform/ai-security/config";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: AI app security — one app's settings, in the caller's environment.
//   GET  the policy (defaults when never set), its version, and the
//        environment's config signing keys (public JWKS) for SDKs to pin
//   PUT  change it: modes per check, allow-lists, tool permission rules,
//        limits. Strictly parsed (400 naming the field), audited with the
//        checks that changed and which enforce; the version goes up so SDKs
//        apply it on their next refresh.

type Ctx = { params: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Ctx) {
	let app: string;
	try {
		app = appName((await context.params).app);
	} catch (err) {
		return aiSecurityError(err);
	}
	return withAiSecurityCaller(request, async (caller) => {
		const [record, signingKeys] = await Promise.all([getAppPolicy(caller.databaseConfigId, app), configSigningKeys(caller.databaseConfigId).catch(() => null)]);
		return { ...record, signingKeys };
	});
}

async function PUTHandler(request: Request, context: Ctx) {
	let app: string;
	let body: Record<string, unknown>;
	try {
		app = appName((await context.params).app);
		body = await readBody(request);
	} catch (err) {
		return aiSecurityError(err);
	}
	return withAiSecurityCaller(request, async (caller) => {
		const before = await getAppPolicy(caller.databaseConfigId, app);
		const parsed = parseAiSecurityPolicy(body.policy ?? body, before.policy);
		if (!parsed.ok) throw new AiSecurityRouteError(getMessage().AI_SECURITY_INVALID_SETTING(parsed.field), 400);
		const changed = changedChecks(before.policy, parsed.policy);
		if (!changed.length) return { ...before, changed };
		const saved = await saveAppPolicy(caller.databaseConfigId, app, parsed.policy, caller.userId);
		await recordAuditEvent({
			action: "ai_security.policy.update",
			targetType: "app",
			targetId: app.slice(0, 200),
			metadata: { changed: changed.join(","), enforcing: enforcing(parsed.policy).join(","), version: saved.version },
		}).catch(() => undefined);
		return { ...saved, changed };
	});
}

export const GET = withResolvedParams(withRouteAccess("ai_security.read", GETHandler));
export const PUT = withResolvedParams(withRouteAccess("ai_security.manage", withAudit(PUTHandler)));
