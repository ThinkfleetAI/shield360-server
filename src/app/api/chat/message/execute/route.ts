import { resolveRequestAuth } from "@/helpers/server/auth";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { validateSQL } from "@/lib/platform/chat/sql-validator";
import { updateMessage } from "@/lib/platform/chat/conversation";
import { isNativeSqlChatAvailable } from "@/lib/telemetry-source";
import { TELEMETRY_SOURCE_CHAT_NATIVE_ONLY } from "@/constants/messages/en";
import { SHIELD360_CONTEXT_HEADERS } from "@/constants/shield360-context";
import { authorizeTelemetrySQLRouting } from "@/lib/platform/chat/telemetry-sql-routing";
import { NextRequest } from "next/server";
import { withDemoReadOnly } from "@/lib/demo/read-only";

async function handlePost(request: NextRequest) {
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth) {
		return Response.json("Unauthorized", { status: 401 });
	}

	// Natural-language SQL chat runs raw ClickHouse SQL, so it is only
	// available through the ClickHouse connector routed for intelligence.
	const environment =
		request.headers.get(SHIELD360_CONTEXT_HEADERS.environment) || undefined;
	const chatSource = await isNativeSqlChatAvailable({
		signal: "intelligence",
		environment,
		...(auth.databaseConfigId ? { dbConfigId: auth.databaseConfigId } : {}),
	});
	if (!chatSource.available) {
		return Response.json(
			{ err: TELEMETRY_SOURCE_CHAT_NATIVE_ONLY(chatSource.sourceName) },
			{ status: 409 }
		);
	}

	const body = await request.json();
	const { messageId, query } = body;

	if (!query) {
		return Response.json("Missing query", { status: 400 });
	}

	// Validate SQL
	const validation = validateSQL(query);
	if (!validation.valid) {
		return Response.json({ err: validation.error }, { status: 400 });
	}
	const routing = await authorizeTelemetrySQLRouting(validation.query!, {
		environment,
		databaseConfigId: chatSource.databaseConfigId!,
	});
	if (!routing.allowed) {
		return Response.json({ err: routing.error }, { status: 409 });
	}

	const startTime = Date.now();

	// Execute with readonly mode
	const { data, err } = await intelligenceDataCollector(
		{
			query: validation.query!,
			enable_readonly: true,
		},
		"query",
		chatSource.databaseConfigId
	);

	const executionTimeMs = Date.now() - startTime;

	if (err) {
		return Response.json({ err }, { status: 400 });
	}

	const results = data as any[];
	const stats = {
		rowsRead: results?.length || 0,
		executionTimeMs,
		bytesRead: 0,
	};

	// Update message with query result and stats if messageId provided
	if (messageId) {
		// SHIELD: the environment the conversation routes use; what may be kept follows its data retention setting.
		await updateMessage(messageId, {
			queryResult: JSON.stringify(results || []),
			// SHIELD: which tables were read decides how content is withheld.
			sql: validation.query!,
			queryRowsRead: stats.rowsRead,
			queryExecutionTimeMs: stats.executionTimeMs,
			queryBytesRead: stats.bytesRead,
		}, auth.databaseConfigId);
	}

	return Response.json({ data: results, stats });
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost, { ai: true });
