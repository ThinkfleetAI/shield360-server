import getMessage from "@/constants/messages";
import { requireRouteAccess } from "@/lib/access/route-access";
import { redactSecrets } from "@/lib/agent-tests/redact";
import { SuiteConfigError } from "@/lib/agent-tests/suites";
import { AgentTestsInputError, vaultKeysOf } from "@/lib/agent-tests/targets";
import { consoleLog } from "@/utils/log";

// Shared plumbing for the agent-tests routes.

export type RouteContext = { params: { id: string } };

/** The request body as an object, or a 400 for anything that is not a JSON object. */
export async function readJson(request: Request): Promise<{ body: Record<string, unknown>; error?: undefined } | { error: Response }> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return { error: Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }) };
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return { error: Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }) };
	}
	return { body: body as Record<string, unknown> };
}

export function errorResponse(error: unknown): Response {
	if (error instanceof SuiteConfigError) return Response.json({ err: error.message, issues: error.issues }, { status: 400 });
	// SHIELD: agent tests red teaming — invalid red-team options carry every issue, as a suite's do.
	if (error instanceof AgentTestsInputError && Array.isArray((error as { issues?: unknown }).issues)) {
		return Response.json({ err: error.message, issues: (error as unknown as { issues: string[] }).issues }, { status: error.status });
	}
	if (error instanceof AgentTestsInputError) return Response.json({ err: error.message }, { status: error.status });
	consoleLog(`Agent tests request failed: ${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}

export const notFound = () => Response.json({ err: getMessage().AGENT_TESTS_NOT_FOUND }, { status: 404 });

/**
 * A target that reads vault secrets sends them somewhere; only someone who may
 * use stored secrets may say where.
 */
export async function requireVaultAccessFor(settings: unknown, request: Request): Promise<Response | null> {
	if (!vaultKeysOf(settings).length) return null;
	return requireRouteAccess("vault.read", request);
}
