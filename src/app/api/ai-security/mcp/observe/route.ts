import getMessage from "@/constants/messages";
import { recordObservedTools, type ObservedTool } from "@/lib/platform/ai-security/store";
import { AiSecurityRouteError, aiSecurityError, appName, NO_STORE, readBody, sdkTenant } from "@/lib/platform/ai-security/route";

export const dynamic = "force-dynamic";

// SHIELD: AI app security — POST /api/ai-security/mcp/observe
//
// An app's SDK reports MCP tools it has no pin for, or whose description or
// schema changed: server name, version and publisher, and per tool its name,
// the SHA-256 of its description and of its input schema, the description
// (the tool author's text, capped) and the SDK's poisoning score. Each new
// one waits in the app's Security tab for someone to approve or reject it;
// approving adds the pin the SDK enforces. API keys only.

const PER_MINUTE = Number(process.env.SHIELD360_AI_SECURITY_OBSERVE_PER_MINUTE) || 120;
const HASH = /^[0-9a-f]{64}$/;
const NAME = /^[^\u0000-\u001f]{1,200}$/;
const RULE = /^[a-z0-9_.-]{1,80}$/;

export async function POST(request: Request) {
	const m = getMessage();
	try {
		const tenantId = await sdkTenant(request, "observe", PER_MINUTE);
		const body = await readBody(request);
		const app = appName(body.app);
		const server = body.server as Record<string, unknown> | undefined;
		if (!server || typeof server !== "object" || typeof server.name !== "string" || !NAME.test(server.name)) throw new AiSecurityRouteError(m.AI_SECURITY_INVALID_JSON, 400);
		const opt = (v: unknown) => (typeof v === "string" && NAME.test(v) ? v.slice(0, 100) : null);
		if (!Array.isArray(body.tools) || body.tools.length > 200) throw new AiSecurityRouteError(m.AI_SECURITY_INVALID_JSON, 400);
		const tools: ObservedTool[] = [];
		for (const raw of body.tools) {
			const t = raw as Record<string, unknown>;
			if (!t || typeof t.name !== "string" || !NAME.test(t.name) || !HASH.test(String(t.descriptionHash)) || !HASH.test(String(t.schemaHash))) {
				throw new AiSecurityRouteError(m.AI_SECURITY_INVALID_JSON, 400);
			}
			const score = typeof t.poisoningScore === "number" && t.poisoningScore >= 0 && t.poisoningScore <= 1 ? t.poisoningScore : 0;
			tools.push({
				name: t.name,
				descriptionHash: String(t.descriptionHash),
				schemaHash: String(t.schemaHash),
				description: typeof t.description === "string" ? t.description.slice(0, 4000) : "",
				poisoningScore: score,
				poisoningRules: Array.isArray(t.poisoningRules) ? t.poisoningRules.filter((r): r is string => typeof r === "string" && RULE.test(r)).slice(0, 30) : [],
			});
		}
		const { added } = await recordObservedTools(tenantId, app, { name: server.name, version: opt(server.version), publisher: opt(server.publisher) }, tools);
		return Response.json({ added }, { headers: NO_STORE });
	} catch (err) {
		return aiSecurityError(err);
	}
}
