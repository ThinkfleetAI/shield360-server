import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { requireRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { describeParams, proposalKey, spendProposal, verifyProposal } from "@/lib/platform/chat/proposals";
import { REX_TOOL_ACCESS } from "@/lib/platform/chat/tool-access";
import { runConfirmedRexTool } from "@/lib/platform/chat/tools";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/chat/proposals — { action: "check" | "confirm", token }
 *
 * SHIELD: security — the only way a change Rex proposed is carried out
 * (lib/platform/chat/proposals.ts). "check" says whether the proposal is
 * valid for the caller and what it would change; "confirm" carries it out.
 *
 * Confirming needs a signed-in person (not an API key) who is the person the
 * proposal was made for, a proposal that is untampered, unexpired and unused,
 * and that person's own permission for the change: the same permission the
 * change's own API route asks for.
 */
async function handlePost(request: Request) {
	const m = getMessage();
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth?.userId) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE });
	if (auth.via === "apiKey") return Response.json({ err: m.REX_PROPOSAL_PERSON_ONLY }, { status: 403, headers: NO_STORE });

	let body: { action?: unknown; token?: unknown };
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	if (!body || typeof body !== "object" || (body.action !== "check" && body.action !== "confirm")) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}

	const [failure, proposal] = verifyProposal(body.token, proposalKey());
	if (failure === "unavailable") return Response.json({ err: m.REX_PROPOSAL_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	if (failure === "expired") return Response.json({ err: m.REX_PROPOSAL_EXPIRED, reason: "expired" }, { status: 410, headers: NO_STORE });
	if (failure || !proposal) return Response.json({ err: m.REX_PROPOSAL_INVALID, reason: failure }, { status: 400, headers: NO_STORE });
	if (proposal.userId !== auth.userId) return Response.json({ err: m.REX_PROPOSAL_NOT_YOURS, reason: "user" }, { status: 403, headers: NO_STORE });

	// The project the proposal was made in must be the person's current one:
	// their permission below is checked there.
	const { getDBConfigByUser } = await import("@/lib/db-config");
	const current = await getDBConfigByUser(true).catch(() => null);
	if (!current || (current as { id?: string }).id !== proposal.databaseConfigId) {
		return Response.json({ err: m.REX_PROPOSAL_OTHER_PROJECT, reason: "project" }, { status: 409, headers: NO_STORE });
	}

	// The person's own permission for the change, as its API route asks it.
	const access = REX_TOOL_ACCESS[proposal.tool];
	if (access) {
		const denied = await requireRouteAccess(access, request);
		if (denied) return denied;
	}

	if (body.action === "check") {
		return Response.json(
			{ data: { tool: proposal.tool, params: describeParams(proposal.params), expiresAt: proposal.expiresAt.toISOString() } },
			{ headers: NO_STORE }
		);
	}

	if (!(await spendProposal(proposal.nonce))) {
		return Response.json({ err: m.REX_PROPOSAL_USED, reason: "used" }, { status: 409, headers: NO_STORE });
	}
	try {
		const result = (await runConfirmedRexTool(proposal.tool, proposal.params, {
			userId: auth.userId,
			databaseConfigId: proposal.databaseConfigId,
			environment: proposal.environment,
		})) as { success?: boolean; error?: string; message?: string } | undefined;
		if (!result || result.success === false) {
			return Response.json({ err: result?.error || m.REX_PROPOSAL_FAILED }, { status: 422, headers: NO_STORE });
		}
		return Response.json({ data: { tool: proposal.tool, message: result.message ?? null } }, { headers: NO_STORE });
	} catch {
		return Response.json({ err: m.REX_PROPOSAL_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withAudit(withDemoReadOnly(handlePost));
