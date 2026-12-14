import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { appBaseUrl } from "@/lib/alerts/channels/format";
import { sendToChannel } from "@/lib/alerts/channels/send";
import { organisationOfConfig } from "@/lib/audit/record";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { placeOf, ticketOf } from "@/lib/platform/cost-of-code/fixes";
import { readCostPatterns } from "@/lib/platform/cost-of-code/patterns";
import prisma from "@/lib/prisma";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: code cost — a costly code pattern sent as a ticket to one of the
// organisation's alert channels (Slack, Teams, email, PagerDuty, or a signed
// webhook into a tracker): what it is, where, what it cost and how to fix it.
// GET lists the enabled channels and whether the caller may send; POST sends
// one finding to one channel (costs.manage, audited, rate limited). The
// finding is read from the caller's own project and the channel from its
// organisation; the body only names them.

const NO_STORE = { "Cache-Control": "no-store" };
const FINGERPRINT = /^[0-9a-f]{32}$/;
const CHANNEL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SENDS_PER_MINUTE = 20;

type Place = { tenantId: string; organisationId: string };

async function placeOfRequest(request: Request): Promise<[Response | null, Place | null]> {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return [Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403, headers: NO_STORE }), null];
	}
	const organisationId = await organisationOfConfig(tenantId).catch(() => undefined);
	if (!organisationId) return [Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 403, headers: NO_STORE }), null];
	return [null, { tenantId, organisationId }];
}

async function GETHandler(request: Request) {
	const [denied, place] = await placeOfRequest(request);
	if (denied || !place) return denied!;
	const [principal, channels] = await Promise.all([
		currentPrincipal(request).catch(() => null),
		prisma.alertChannel.findMany({ where: { organisationId: place.organisationId, enabled: true }, select: { id: true, name: true, type: true }, orderBy: { name: "asc" }, take: 200 }),
	]);
	const canSend = !!principal && allowsOrganisationWide({ permissions: principal.permissions }, "costs.manage");
	return Response.json({ data: { channels, canSend } }, { headers: NO_STORE });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.COMPUTE_COSTS_RATE_INVALID_JSON }, { status: 400, headers: NO_STORE });
	}
	const { fingerprint, channelId } = (body ?? {}) as { fingerprint?: unknown; channelId?: unknown };
	if (typeof fingerprint !== "string" || !FINGERPRINT.test(fingerprint) || typeof channelId !== "string" || !CHANNEL_ID.test(channelId)) {
		return Response.json({ err: m.COST_FIX_SEND_INVALID }, { status: 400, headers: NO_STORE });
	}
	const [denied, place] = await placeOfRequest(request);
	if (denied || !place) return denied!;
	const principal = await currentPrincipal(request).catch(() => null);
	const who = principal?.userId ? `user-${principal.userId}` : `config-${place.tenantId}`;
	const limit = await getLimiter().consume(`cost-pattern-send/${who}`, SENDS_PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json({ err: m.COST_FIX_SEND_RATE_LIMITED }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	}
	const [report, channel] = await Promise.all([
		readCostPatterns(place.tenantId),
		prisma.alertChannel.findFirst({ where: { id: channelId, organisationId: place.organisationId, enabled: true } }),
	]);
	const finding = report.findings.find((f) => f.fingerprint === fingerprint);
	if (!finding || !channel) return Response.json({ err: m.COST_FIX_SEND_NOT_FOUND }, { status: 404, headers: NO_STORE });

	const base = appBaseUrl();
	const link = base ? `${base}/costs?tab=code` : null;
	const ticket = ticketOf(finding, link);
	const now = new Date();
	const result = await sendToChannel(channel, {
		deliveryId: `cost-pattern-${fingerprint}-${now.getTime()}`,
		alertId: fingerprint,
		kind: "cost_pattern",
		severity: "info",
		status: "firing",
		action: "fire",
		title: ticket.title,
		body: ticket.body,
		url: link,
		firedAt: now.toISOString(),
		occurrences: 1,
		attributes: { rule: finding.ruleId, place: placeOf(finding), app: finding.app, ...(finding.runtime ? { monthlyCost: finding.runtime.monthly } : {}) },
	});
	await recordAuditEvent({
		action: "costs.code.pattern.send",
		targetType: "alert_channel",
		targetId: channel.id,
		metadata: { tenantId: place.tenantId, fingerprint, rule: finding.ruleId, outcome: result.ok ? "success" : "failure" },
	}).catch(() => undefined);
	if (!result.ok) {
		consoleLog(`Cost pattern not sent to channel ${channel.id}: ${result.error || "error"}`);
		return Response.json({ err: m.COST_FIX_SEND_FAILED }, { status: 502, headers: NO_STORE });
	}
	return Response.json({ data: { sent: true, channel: channel.name } }, { headers: NO_STORE });
}

export const GET = withRouteAccess("costs.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("costs.manage", withAudit(POSTHandler), { requireDbConfig: true });
