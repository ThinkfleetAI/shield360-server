import getMessage from "@/constants/messages";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import type { MetricParams } from "@/lib/platform/common";
import { availableTypes, centerCaller, generateReport } from "@/lib/reports/center/generate";
import { centerError, NO_STORE } from "@/lib/reports/center/route";
import { listReports } from "@/lib/reports/center/store";
import { parseGenerateInput, type CenterView } from "@/lib/reports/center/types";
import { isValidTimeZone } from "@/lib/timezone";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// SHIELD: the report center, for the caller's current environment (never one
// named by the request).
//   GET   the report types the organisation's modules include, and the
//         environment's latest generated reports (who, when, what they cover)
//   POST  { type, … } generates one now (lib/reports/center/types.ts), keeps
//         it in the history and answers its id; audited
// Generating only reads, so a monitoring provider's staff member under a
// grant may do it (report_center.read is one of their reads); people are
// pseudonymized for them and downloads stay refused.

async function GETHandler(request: Request) {
	try {
		const caller = await centerCaller(request);
		const [types, history] = await Promise.all([availableTypes(caller.organisationId), listReports(caller, caller)]);
		const view: CenterView = { types, history, canDownload: caller.canDownload, canManage: caller.canManage };
		return Response.json({ data: view }, { headers: NO_STORE });
	} catch (err) {
		return centerError(err);
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	const [error, input] = parseGenerateInput(body);
	if (error || !input) return Response.json({ err: error ?? m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const tz = (body as { tz?: unknown }).tz;
	if (tz !== undefined && (typeof tz !== "string" || !isValidTimeZone(tz))) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	try {
		const caller = await centerCaller(request);
		const params = { environment: getRequestEnvironment(request) } as Partial<MetricParams>;
		const report = await generateReport(caller, input, { now: new Date(), params, tz: (tz as string | undefined) ?? null });
		return Response.json({ data: report }, { status: 201, headers: NO_STORE });
	} catch (err) {
		return centerError(err);
	}
}

export const GET = withRouteAccess("report_center.read", GETHandler, { requireDbConfig: true });
// Generating keeps the report in the history, so the read-only demo refuses it.
export const POST = withRouteAccess("report_center.read", withDemoReadOnly(POSTHandler), { requireDbConfig: true });
