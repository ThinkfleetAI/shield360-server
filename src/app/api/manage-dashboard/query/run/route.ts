import { SERVER_EVENTS } from "@/constants/events";
import getMessage from "@/constants/messages";
import { requireRouteAccess } from "@/lib/access/route-access";
// SHIELD: demo — saved widgets only (lib/demo/dashboard-query.ts).
import { refuseDemoDashboardQuery } from "@/lib/demo/dashboard-query";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { runWidgetQuery } from "@/lib/platform/manage-dashboard/widget";
// SHIELD: dashboard variables — validated on the server before they bind.
import { getBoardVariables } from "@/lib/platform/manage-dashboard/board";
import { validatedVariables, withoutVars } from "@/lib/platform/manage-dashboard/variable-options";
import PostHogServer from "@/lib/posthog";
import { getCurrentUser } from "@/lib/session";
import asaw from "@/utils/asaw";
import { NextRequest } from "next/server";

// SHIELD: per-person limits on dashboard queries. A dashboard fires one request
// per widget and auto-refresh repeats them, so saved widgets get a generous
// allowance; ad-hoc SQL (`userQuery`, the widget editor) gets a tighter one.
const WINDOW_MS = 60_000;

function perMinute(name: string, fallback: number): number {
	const parsed = Number(process.env[name]);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export async function POST(request: NextRequest) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });

	const denied = await requireRouteAccess("dashboard.read");
	if (denied) return denied;

	const messages = getMessage();
	let body: {
		widgetId?: string;
		userQuery?: string;
		filter?: unknown;
		sourceId?: string | null;
		signal?: string;
		structuredQuery?: unknown;
		boardId?: unknown;
		variables?: unknown;
	};
	try {
		body = await request.json();
	} catch {
		return Response.json(
			{ err: messages.MANAGE_MODELS_INVALID_JSON },
			{ status: 400 }
		);
	}

	const { widgetId, userQuery, filter, sourceId, signal, structuredQuery } = body;
	if (!widgetId || typeof widgetId !== "string") {
		return Response.json(
			{ err: messages.WIDGET_FETCH_FAILED },
			{ status: 400 }
		);
	}
	if (userQuery !== undefined && userQuery !== null && typeof userQuery !== "string") {
		return Response.json(
			{ err: messages.WIDGET_QUERY_ONLY_SELECT },
			{ status: 400 }
		);
	}

	const limiter = getLimiter();
	const userId = String(user.id);
	const checks = [
		limiter.consume(
			`dashboard:query-run:${userId}`,
			perMinute("SHIELD360_DASHBOARD_QUERY_RUNS_PER_MINUTE", 600),
			WINDOW_MS
		),
		...(userQuery
			? [
					limiter.consume(
						`dashboard:query-run:sql:${userId}`,
						perMinute("SHIELD360_DASHBOARD_SQL_RUNS_PER_MINUTE", 60),
						WINDOW_MS
					),
				]
			: []),
	];
	const blocked = (await Promise.all(checks)).find((result) => !result.allowed);
	if (blocked) {
		return Response.json(
			{ err: messages.DASHBOARD_QUERY_RATE_LIMITED },
			{
				status: 429,
				headers: {
					"Retry-After": String(Math.max(1, Math.ceil(blocked.resetMs / 1000))),
				},
			}
		);
	}

	const startTimestamp = Date.now();
	const environment = request.headers?.get?.("x-shield360-environment") || undefined;
	// SHIELD: dashboard variables — a caller's own filter.vars is dropped; the
	// board's variables, with the chosen values kept only where they are on
	// each variable's allowed list, take its place.
	const baseFilter =
		filter && typeof filter === "object"
			? {
					...withoutVars(filter as Record<string, unknown>),
					environment:
						(filter as Record<string, unknown>).environment || environment,
				}
			: filter;
	// SHIELD: demo — no caller SQL, and only plain filter values, in the demo.
	const demoRefusal = await refuseDemoDashboardQuery(request, { ...body, filter: baseFilter });
	if (demoRefusal) return demoRefusal;
	const boardId = typeof body.boardId === "string" && /^[0-9a-f-]{36}$/i.test(body.boardId) ? body.boardId : null;
	const boardVariables = boardId ? await getBoardVariables(boardId) : [];
	const routedFilter =
		boardVariables.length && baseFilter && typeof baseFilter === "object"
			? {
					...baseFilter,
					vars: await validatedVariables(boardId as string, boardVariables, body.variables, baseFilter as Parameters<typeof runWidgetQuery>[1]["filter"]),
				}
			: baseFilter;
	const res = await runWidgetQuery(widgetId, {
		userQuery: userQuery || undefined,
		filter: routedFilter as Parameters<typeof runWidgetQuery>[1]["filter"],
		sourceId,
		signal: signal as Parameters<typeof runWidgetQuery>[1]["signal"],
		structuredQuery: structuredQuery as Parameters<
			typeof runWidgetQuery
		>[1]["structuredQuery"],
		abortSignal: request.signal,
	});
	PostHogServer.fireEvent({
		event: res.err
			? SERVER_EVENTS.DASHBOARD_QUERY_RUN_FAILURE
			: SERVER_EVENTS.DASHBOARD_QUERY_RUN_SUCCESS,
		startTimestamp,
		sampleKey: widgetId,
	});
	return Response.json(res);
}
