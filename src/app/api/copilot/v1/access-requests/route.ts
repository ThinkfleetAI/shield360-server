import getMessage from "@/constants/messages";
import { appBaseUrl } from "@/lib/alerts/channels/format";
import { isDatabaseConfigReadOnly } from "@/lib/offboarding/lifecycle";
import { requestAccess } from "@/lib/platform/copilot/access-request";
import { copilotRoute, jsonObject } from "@/lib/platform/copilot/route";

export const dynamic = "force-dynamic";

// POST /api/copilot/v1/access-requests — SHIELD: "Request access to <tool>".
// Files an AI request for review as the person signed in to the Copilot agent
// (OAuth). { tool, vendor?, assetType?, purpose, justification, useCase?,
// dataTypes?, days?, <the eight EU AI Act Art. 5 screening answers> }. The
// audit record holds ids and codes, never the free text.

const MAX_BODY = 16 * 1024;

export const POST = copilotRoute("copilot.access_request.create", "change", async ({ caller, request }) => {
	const m = getMessage();
	const body = await jsonObject(request, MAX_BODY);
	if (!body) return { status: 400, body: { err: m.MALFORMED_INPUTS } };
	// A closing organisation is read-only, whoever asks.
	if (await isDatabaseConfigReadOnly(caller.tenantId)) return { status: 403, body: { err: m.OFFBOARDING_READ_ONLY } };
	const outcome = await requestAccess(caller.tenantId, caller.userId, body, appBaseUrl());
	if (!outcome.ok) return { status: outcome.status, body: { err: outcome.err } };
	return {
		status: 201,
		body: {
			id: outcome.request.id,
			status: outcome.request.status,
			name: outcome.request.name,
			// SHIELD: EU AI Act Art. 5 — the screening's outcome; held requests link straight to the questions.
			screening: outcome.reply.screening,
			flagged: outcome.reply.flagged,
			link: outcome.reply.link,
			linkTitle: outcome.reply.linkTitle,
			screeningLink: outcome.reply.screeningLink,
			summary: outcome.reply.summary,
		},
		targetId: outcome.request.id,
		audit: {
			assetType: outcome.request.assetType,
			dataCategories: outcome.request.dataCategories.join(","),
			requestedDays: outcome.request.requestedDays,
			screening: outcome.reply.screening,
		},
	};
});
