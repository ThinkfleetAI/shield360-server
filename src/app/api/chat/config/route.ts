import { getChatConfig, resolveChatApiKey, upsertChatConfig } from "@/lib/platform/chat/config";
import { cachedChatHealth, getChatHealth, probeChatModel } from "@/lib/platform/chat/health";
import { platformChatConfig } from "@/lib/platform/chat/litellm";
import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { NextRequest } from "next/server";
import asaw from "@/utils/asaw";
// SHIELD: audited, and refused while a self-hosted licence is read-only.
import { withAudit } from "@/lib/audit/route";
// SHIELD: security — the model Rex and the AI analyst run on, and the key it
// spends, are the analyst's settings, not any member's.
import { withRouteAccess } from "@/lib/access/route-access";

export async function GET(request: NextRequest) {
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth) {
		return Response.json("Unauthorized", { status: 401 });
	}

	const { data, err } = await getChatConfig(auth.databaseConfigId);

	if (err) {
		return Response.json(err, { status: 400 });
	}

	// No configuration of their own: in the cloud, the platform gateway
	// serves them, and the page should say so rather than ask for a key.
	const platform = data ? null : platformChatConfig();
	const effective = data ?? (platform ? { provider: platform.provider, model: platform.model, managed: true } : undefined);

	// The last verdict on whether the model answers. Only a fresh cached one
	// is returned here — a probe can take seconds, and this is on the chat
	// page's load — but a stale or missing one is refreshed in the background
	// so the next load has it.
	let health = null;
	if (effective) {
		health = cachedChatHealth(auth.databaseConfigId, effective.provider, effective.model);
		if (!health) {
			void getChatHealth(auth.databaseConfigId).catch(() => null);
		}
	}

	return Response.json({ data: effective, health });
}

async function POSTHandler(request: NextRequest) {
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth) {
		return Response.json("Unauthorized", { status: 401 });
	}

	let formData: Record<string, any>;
	try {
		formData = (await request.json()) || {};
	} catch {
		return Response.json(getMessage().CHAT_CONFIG_INVALID_JSON, { status: 400 });
	}

	if (!formData.provider || !formData.model || !formData.vaultId) {
		return Response.json("Missing required fields: provider, model, vaultId", {
			status: 400,
		});
	}

	// A model is saved only once it has answered. A retired model, a wrong
	// key or an unreachable gateway is refused here, with the provider's own
	// words, rather than discovered by the next person to ask Rex something.
	const { apiKey, err: keyErr } = await resolveChatApiKey(String(formData.vaultId), auth.databaseConfigId);
	if (keyErr || !apiKey) {
		return Response.json(typeof keyErr === "string" ? keyErr : "The selected vault secret could not be read.", { status: 400 });
	}
	const health = await probeChatModel({
		provider: String(formData.provider),
		model: String(formData.model),
		apiKey,
	});
	if (!health.ok) {
		return Response.json(getMessage().CHAT_SETTINGS_MODEL_REFUSED(health.error || "no answer"), { status: 400 });
	}

	const [err, data] = await asaw(
		upsertChatConfig(
			{
				provider: formData.provider,
				model: formData.model,
				vaultId: formData.vaultId,
				meta: formData.meta || "{}",
			},
			auth.databaseConfigId
		)
	);

	if (err) {
		return Response.json(err, { status: 400 });
	}

	return Response.json(data);
}

// SHIELD: audited; refused while a self-hosted licence is read-only (withAudit).
export const POST = withAudit(withRouteAccess("analyst.settings", POSTHandler));
