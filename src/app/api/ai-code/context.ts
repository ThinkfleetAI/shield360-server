import { getRequestEnvironment } from "@/constants/shield360-context";
import { collectorRequestContext, type CollectorRequestContext } from "@/lib/platform/collector/read-context";
import { requireCurrentProject } from "@/lib/platform/connectors/pull/crud";
import { AI_CODE_NO_PROJECT } from "@/constants/messages/en";

// Shared plumbing for the AI code routes: the tenant the caller reads as, the
// project whose settings and repositories apply, and the environment.

export type AiCodeRequestContext = CollectorRequestContext & {
	projectId?: string;
	environment?: string;
};

export async function aiCodeRequestContext(request: Request): Promise<AiCodeRequestContext> {
	const context = await collectorRequestContext(request);
	if (context.denied) return context;
	let projectId: string;
	try {
		projectId = (await requireCurrentProject()).projectId;
	} catch {
		return { ...context, denied: Response.json({ err: AI_CODE_NO_PROJECT }, { status: 400 }) };
	}
	return { ...context, projectId, environment: getRequestEnvironment(request) || "production" };
}
