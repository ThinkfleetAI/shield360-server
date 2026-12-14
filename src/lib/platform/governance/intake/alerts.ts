// SHIELD: AI intake — alerts, through the existing alert kinds and channels.
//
//   intake.submitted  a request was submitted (or answered) and waits for review
//   intake.decided    a request was approved or rejected
//   intake.expiring   an approval lapses within INTAKE_LIMITS.expiringWithinDays;
//                     raised once per expiry date by the daily job
//
// Alerts go to chat and email, so they carry the asset type, statuses, the
// rating and dates, and the asset's name as the inventory knows it
// (alertAssetName): never the purpose, justification or anything else a
// person typed.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { alertSafeName, assetDisplayName } from "@/lib/platform/governance/inventory/display";
import { describeKey } from "@/lib/platform/governance/inventory/keys";
import { reportDay } from "@/lib/platform/governance/report-format";
import { assetKeyFor } from "./effects";
import { INTAKE_LIMITS, intakeHref, type IntakeView } from "./types";


/**
 * SHIELD: the asset an alert may name: the inventory's name for a tool, model
 * or vendor the request is tied to by key. The request's own name is used only
 * when it is that same asset's name (it gives the same key) and is plain; any
 * other text a person typed never reaches an alert. Applications, agents and
 * MCP servers are keyed by ids, so their alerts name no asset.
 */
export function alertAssetName(request: { assetKey: string | null; assetType: string; name: string }): string {
	if (!request.assetKey) return "";
	const { type } = describeKey(request.assetKey);
	if (type !== "tool" && type !== "model" && type !== "vendor") return "";
	const typed = (request.name || "").trim();
	if (alertSafeName(typed) && assetKeyFor({ assetKey: null, assetType: type, name: typed, vendor: typed }) === request.assetKey) return typed;
	return alertSafeName(assetDisplayName({ key: request.assetKey }));
}

const DAY_MS = 86_400_000;

export type AlertDeps = { emit: typeof emitAlertEvent };
const liveDeps: AlertDeps = { emit: emitAlertEvent };

async function scopeOf(tenantId: string): Promise<{ organisationId: string; projectId: string } | null> {
	if (!isValidTenantId(tenantId)) return null;
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId;
	return organisationId && config?.projectId ? { organisationId, projectId: config.projectId } : null;
}

const typeLabel = (type: string) => getMessage().INVENTORY_TYPE_LABELS[type] || type;

/** A request waits for review. Never throws. */
export async function alertSubmitted(tenantId: string, request: IntakeView, deps: AlertDeps = liveDeps): Promise<void> {
	try {
		const m = getMessage();
		const scope = await scopeOf(tenantId);
		if (!scope) return;
		await deps.emit({
			...scope,
			databaseConfigId: tenantId,
			kind: "intake.submitted",
			severity: "info",
			title: m.INTAKE_ALERT_SUBMITTED_TITLE(typeLabel(request.assetType), alertAssetName(request)),
			body: m.INTAKE_ALERT_SUBMITTED_BODY(request.dataCategories.length, request.requestedDays),
			link: intakeHref(request.id),
			dedupeKey: `intake:submitted:${request.id}:${request.updatedAt}`,
			attributes: { assetType: request.assetType, status: request.status, dataCategories: request.dataCategories.length, requestedDays: request.requestedDays },
		});
	} catch (err) {
		consoleLog(`AI intake submitted alert failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
}

/**
 * SHIELD: EU AI Act Art. 5 — a request is held until its requester answers the
 * prohibited-practice screening. At most one alert a day per request. Never throws.
 */
export async function alertScreeningNeeded(tenantId: string, request: IntakeView, deps: AlertDeps = liveDeps, now = new Date()): Promise<void> {
	try {
		const m = getMessage();
		const scope = await scopeOf(tenantId);
		if (!scope) return;
		await deps.emit({
			...scope,
			databaseConfigId: tenantId,
			kind: "intake.screening_needed",
			severity: "info",
			title: m.INTAKE_ALERT_SCREENING_TITLE(typeLabel(request.assetType), alertAssetName(request)),
			body: m.INTAKE_ALERT_SCREENING_BODY,
			link: intakeHref(request.id),
			dedupeKey: `intake:screening:${request.id}:${now.toISOString().slice(0, 10)}`,
			attributes: { assetType: request.assetType, status: request.status },
		});
	} catch (err) {
		consoleLog(`AI intake screening alert failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
}

/** A request was approved or rejected. Never throws. */
export async function alertDecided(tenantId: string, request: IntakeView, deps: AlertDeps = liveDeps): Promise<void> {
	try {
		const m = getMessage();
		if (request.status !== "approved" && request.status !== "rejected") return;
		const scope = await scopeOf(tenantId);
		if (!scope) return;
		const expires = request.decisionExpiresAt?.slice(0, 10) ?? "";
		await deps.emit({
			...scope,
			databaseConfigId: tenantId,
			kind: "intake.decided",
			severity: request.status === "approved" && request.riskRating === "high" ? "warning" : "info",
			title: m.INTAKE_ALERT_DECIDED_TITLE(typeLabel(request.assetType), m.INTAKE_STATUS_LABELS[request.status] || request.status, alertAssetName(request)),
			body: request.status === "approved" ? m.INTAKE_ALERT_APPROVED_BODY(m.INVENTORY_RISK_LABELS[request.riskRating ?? ""] || "", reportDay(expires)) : m.INTAKE_ALERT_REJECTED_BODY,
			link: intakeHref(request.id),
			dedupeKey: `intake:decided:${request.id}`,
			attributes: { assetType: request.assetType, status: request.status, riskRating: request.riskRating ?? "", expires },
		});
	} catch (err) {
		consoleLog(`AI intake decided alert failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
}

/** Alerts one run raises at most; the rest wait for the next run. */
export const MAX_EXPIRING_ALERTS_PER_RUN = 200;

/**
 * Raises `intake.expiring` for approvals that lapse within the window, once
 * per expiry date (a conditional update, so of two runs at once only one
 * raises it). Run once a day by the control history job.
 */
export async function runIntakeExpiringAlerts(now = new Date(), deps: AlertDeps = liveDeps): Promise<{ expiring: number; alerts: number; failed: number }> {
	const m = getMessage();
	const until = new Date(now.getTime() + INTAKE_LIMITS.expiringWithinDays * DAY_MS);
	const rows = await prisma.aiIntakeRequest.findMany({
		where: { status: "approved", decisionExpiresAt: { gt: now, lte: until } },
		select: {
			id: true,
			databaseConfigId: true,
			assetType: true,
			assetKey: true,
			name: true,
			riskRating: true,
			decisionExpiresAt: true,
			expiringAlertedFor: true,
			databaseConfig: { select: { projectId: true, project: { select: { organisationId: true } } } },
		},
		orderBy: { decisionExpiresAt: "asc" },
		take: 5000,
	});
	let alerts = 0;
	let failed = 0;
	// SHIELD: product modules — Compliance's reminders skip organisations without it.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	for (const row of rows) {
		if (alerts >= MAX_EXPIRING_ALERTS_PER_RUN) break;
		const expires = row.decisionExpiresAt;
		if (!expires || (row.expiringAlertedFor && row.expiringAlertedFor.getTime() === expires.getTime())) continue;
		const organisationId = row.databaseConfig?.project?.organisationId;
		const projectId = row.databaseConfig?.projectId;
		if (!organisationId || !projectId || !isValidTenantId(row.databaseConfigId)) continue;
		if (!(await gate.allows(organisationId))) continue;
		try {
			const { count } = await prisma.aiIntakeRequest.updateMany({
				where: { id: row.id, status: "approved", decisionExpiresAt: expires, expiringAlertedFor: row.expiringAlertedFor },
				data: { expiringAlertedFor: expires },
			});
			if (count !== 1) continue;
			const day = expires.toISOString().slice(0, 10);
			await deps.emit({
				organisationId,
				projectId,
				databaseConfigId: row.databaseConfigId,
				kind: "intake.expiring",
				severity: "warning",
				title: m.INTAKE_ALERT_EXPIRING_TITLE(typeLabel(row.assetType), alertAssetName({ assetKey: row.assetKey ?? null, assetType: row.assetType, name: row.name ?? "" })),
				body: m.INTAKE_ALERT_EXPIRING_BODY(reportDay(day)),
				link: intakeHref(row.id),
				dedupeKey: `intake:expiring:${row.id}:${day}`,
				attributes: { assetType: row.assetType, riskRating: row.riskRating ?? "", expires: day },
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`AI intake expiring alert failed for ${row.id}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		}
	}
	return { expiring: rows.length, alerts, failed };
}
