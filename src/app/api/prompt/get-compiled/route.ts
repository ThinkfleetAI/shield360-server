import { SERVER_EVENTS } from "@/constants/events";
import getMessage from "@/constants/messages";
import { PromptCompiledInput } from "@/constants/prompts";
import { resolveSdkIntelligenceDatabaseConfig } from "@/helpers/server/sdk-intelligence";
import { getCompiledPrompt } from "@/lib/platform/prompt/compiled";
import PostHogServer from "@/lib/posthog";
import asaw from "@/utils/asaw";
import { parseJsonBody } from "@/utils/request-json";

const CORS_METHODS = "POST, OPTIONS";
const CORS_HEADERS =
	"Content-Type, Authorization, x-shield360-organisation-id, x-shield360-project-id, x-shield360-environment, x-shield360-database-config-id";

function getConfiguredAllowedOrigins() {
	return [
		process.env.SHIELD360_ALLOWED_CORS_ORIGINS,
		process.env.SHIELD360_ALLOWED_ORIGINS,
		process.env.NEXTAUTH_URL,
	]
		.filter(Boolean)
		.flatMap((originList) => originList!.split(","))
		.map((origin) => origin.trim())
		.filter(Boolean);
}

function getAllowedCorsOrigin(request: Request) {
	const origin = request.headers.get("Origin");
	if (!origin) return null;

	const host = request.headers.get("Host");
	try {
		const originUrl = new URL(origin);
		if (host && originUrl.host === host) {
			return origin;
		}
	} catch {
		return null;
	}

	return getConfiguredAllowedOrigins().includes(origin) ? origin : null;
}

function getCorsHeaders(origin: string) {
	return {
		"Access-Control-Allow-Origin": origin,
		"Access-Control-Allow-Methods": CORS_METHODS,
		"Access-Control-Allow-Headers": CORS_HEADERS,
		Vary: "Origin",
	};
}

export async function POST(request: Request) {
	const startTimestamp = Date.now();
	const corsOrigin = getAllowedCorsOrigin(request);
	const requestOrigin = request.headers.get("Origin");

	if (requestOrigin && !corsOrigin) {
		return Response.json(
			{ err: "Origin not allowed", res: null },
			{ status: 403 }
		);
	}

	const authorizationHeader = request.headers.get("Authorization") || "";
	let apiKey: string = "";
	if (authorizationHeader.startsWith("Bearer ")) {
		apiKey = authorizationHeader.replace(/^Bearer /, "");
	} else {
		return Response.json({
			err: getMessage().NO_API_KEY,
			res: null,
		});
	}

	const [resolveErr, resolved, resolveStatus] = await resolveSdkIntelligenceDatabaseConfig(
		request,
		apiKey
	);
	if (resolveErr || !resolved) {
		return Response.json(
			{
				err: resolveErr || getMessage().NO_API_KEY,
				res: null,
			},
			// SHIELD: a project or database config outside the key's project
			// is a 403; other failures keep the legacy 200 + err.
			resolveStatus === 403 ? { status: 403 } : undefined
		);
	}

	const parsed = await parseJsonBody<Record<string, any>>(
		request,
		getMessage().MALFORMED_INPUTS
	);
	if (!parsed.ok) {
		return Response.json(
			{ err: getMessage().MALFORMED_INPUTS, res: null },
			{
				status: 400,
				headers: corsOrigin ? getCorsHeaders(corsOrigin) : undefined,
			}
		);
	}
	const formData = parsed.data;

	const promptInput: PromptCompiledInput = {
		id: formData.id,
		name: formData.name,
		version: formData.version,
		apiKey,
		variables: formData.variables || {},
		shouldCompile: !!formData.shouldCompile,
		downloadMetaProperties: formData.metaProperties,
		downloadSource: formData.source,
		databaseConfigId: resolved.databaseConfigId,
	};

	const [err, res]: any = await asaw(getCompiledPrompt(promptInput));
	PostHogServer.fireEvent({
		event: err
			? SERVER_EVENTS.PROMPT_SDK_FETCH_FAILURE
			: SERVER_EVENTS.PROMPT_SDK_FETCH_SUCCESS,
		properties: {
			downloadSource: formData.source,
			resolveVia: resolved.via,
		},
		startTimestamp,
	});

	return Response.json(
		{
			err,
			res,
		},
		{
			headers: corsOrigin ? getCorsHeaders(corsOrigin) : undefined,
		}
	);
}

export async function OPTIONS(request: Request) {
	const corsOrigin = getAllowedCorsOrigin(request);
	if (!corsOrigin) {
		return new Response(null, { status: 403 });
	}

	return new Response(null, {
		status: 204,
		headers: getCorsHeaders(corsOrigin),
	});
}
