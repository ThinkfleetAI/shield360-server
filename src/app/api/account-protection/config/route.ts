import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { collectorRequestContext } from "@/lib/platform/collector/read-context";
import { DEFAULT_CONFIG } from "@/lib/platform/account-protection/types";

export const dynamic = "force-dynamic";

async function GETHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const row = await prisma.accountProtectionConfig.findUnique({
		where: { databaseConfigId: context.tenantId! },
	});

	if (!row) return Response.json({ data: DEFAULT_CONFIG });

	return Response.json({
		data: {
			learningDays: row.learningDays,
			serviceAccountLearningDays: row.serviceAccountLearningDays,
			impossibleTravelSpeedKph: row.impossibleTravelSpeedKph,
			bruteForceThreshold: row.bruteForceThreshold,
			bruteForceWindowMinutes: row.bruteForceWindowMinutes,
			serviceAccounts: safeJsonArray(row.serviceAccounts),
			webhookUrl: row.webhookUrl || "",
			emailAddress: row.emailAddress || "",
			teamsWebhookUrl: row.teamsWebhookUrl || "",
			slackWebhookUrl: row.slackWebhookUrl || "",
			pagerdutyRoutingKey: row.pagerdutyRoutingKey ? "***" : "",
			enabled: row.enabled,
		},
	});
}

async function PUTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body && typeof context.body === "object" ? context.body : {}) as Record<string, unknown>;
	const tenantId = context.tenantId!;

	const dbConfig = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { project: { select: { organisationId: true } } },
	});
	if (!dbConfig?.project) return Response.json({ err: "Tenant not found" }, { status: 404 });

	const data: Record<string, unknown> = {};
	if (typeof body.learningDays === "number") data.learningDays = clamp(body.learningDays, 1, 90);
	if (typeof body.serviceAccountLearningDays === "number") data.serviceAccountLearningDays = clamp(body.serviceAccountLearningDays, 1, 90);
	if (typeof body.impossibleTravelSpeedKph === "number") data.impossibleTravelSpeedKph = clamp(body.impossibleTravelSpeedKph, 100, 5000);
	if (typeof body.bruteForceThreshold === "number") data.bruteForceThreshold = clamp(body.bruteForceThreshold, 3, 100);
	if (typeof body.bruteForceWindowMinutes === "number") data.bruteForceWindowMinutes = clamp(body.bruteForceWindowMinutes, 5, 120);
	if (Array.isArray(body.serviceAccounts)) data.serviceAccounts = JSON.stringify(body.serviceAccounts.map(String).slice(0, 500));
	if (typeof body.webhookUrl === "string") data.webhookUrl = body.webhookUrl.slice(0, 2048) || null;
	if (typeof body.emailAddress === "string") data.emailAddress = body.emailAddress.slice(0, 320) || null;
	if (typeof body.teamsWebhookUrl === "string") data.teamsWebhookUrl = body.teamsWebhookUrl.slice(0, 2048) || null;
	if (typeof body.slackWebhookUrl === "string") data.slackWebhookUrl = body.slackWebhookUrl.slice(0, 2048) || null;
	if (typeof body.pagerdutyRoutingKey === "string") data.pagerdutyRoutingKey = body.pagerdutyRoutingKey.slice(0, 128) || null;
	if (typeof body.enabled === "boolean") data.enabled = body.enabled;

	await prisma.accountProtectionConfig.upsert({
		where: { databaseConfigId: tenantId },
		create: {
			organisationId: dbConfig.project.organisationId,
			databaseConfigId: tenantId,
			...data,
		},
		update: data,
	});

	return Response.json({ ok: true });
}

function clamp(val: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, Math.round(val)));
}

function safeJsonArray(value: string): string[] {
	try {
		const parsed = JSON.parse(value);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

export const GET = withRouteAccess("account_protection.read", GETHandler, { requireDbConfig: true });
export const PUT = withAudit(withRouteAccess("account_protection.configure", PUTHandler, { requireDbConfig: true }));
