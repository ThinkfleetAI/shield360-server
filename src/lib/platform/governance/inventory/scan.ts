import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { getInventory } from "./index";
// SHIELD: inventory lifecycle — changed and vanished assets, and the daily history.
import { runLifecycle, type LifecycleResult } from "./lifecycle/scan";
import type { InventoryAsset, InventoryReport } from "./types";

// New-asset detection: each run registers the assets that have appeared since
// the last one and raises one `inventory.new_asset` alert for each.
//
// "New" means not yet in the register, not "first seen in the lookback
// window": an asset that went quiet for longer than the window and came back
// is the same asset, and its register entry says so. The entry is created
// before the alert is raised and only by the run that created it, so a second
// run — or two runs at once — never raises the same asset twice; the alert's
// dedupe key (`inventory:<assetKey>`) is the second guard.
//
// The first run for a database config registers everything already there
// without an alert for each: installing Shield360 is not a flood of news.
//
// Each later run also raises, for decisions people recorded:
// - `inventory.decision_expired` once for a decision whose expiry fell since
//   the previous run, so each lapse is raised by exactly one run;
// - `inventory.rejected_in_use` for a rejected asset seen since the previous
//   run, at most once a day per asset (the kind's dedupe window).

/** Alerts raised per database config and run; the rest are summed in one more. */
export const MAX_ALERTS_PER_RUN = 25;

export type ScanTenant = { databaseConfigId: string; projectId: string; organisationId: string };

export type ScanResult = {
	databaseConfigId: string;
	baseline: boolean;
	newAssets: number;
	alerts: number;
	expired?: number;
	rejectedInUse?: number;
	error?: string;
	/** SHIELD: inventory lifecycle — what its run found, or why it could not run. */
	lifecycle?: LifecycleResult | { error: string };
};

export type ScanDeps = {
	inventory: (tenantId: string, now: Date) => Promise<InventoryReport>;
	emit: typeof emitAlertEvent;
	/** SHIELD: inventory lifecycle — run on the same report; left out, it is not run. */
	lifecycle?: typeof runLifecycle;
};

const liveDeps: ScanDeps = { inventory: getInventory, emit: emitAlertEvent, lifecycle: runLifecycle };

/** SHIELD: inventory lifecycle — a failure is logged and reported, and never stops the new-asset scan. */
async function lifecycleStep(tenant: ScanTenant, report: InventoryReport, now: Date, deps: ScanDeps): Promise<ScanResult["lifecycle"]> {
	if (!deps.lifecycle) return undefined;
	try {
		return await deps.lifecycle(tenant, report, now, { emit: deps.emit });
	} catch (err) {
		const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
		consoleLog(`AI inventory lifecycle failed for ${tenant.databaseConfigId}: ${message}`);
		return { error: message };
	}
}

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

export function assetLink(key: string) {
	return `/compliance/ai-inventory/asset?key=${encodeURIComponent(key)}`;
}

function alertFor(tenant: ScanTenant, asset: InventoryAsset) {
	const m = getMessage();
	const type = m.INVENTORY_TYPE_LABELS[asset.type] || asset.type;
	return {
		organisationId: tenant.organisationId,
		projectId: tenant.projectId,
		databaseConfigId: tenant.databaseConfigId,
		kind: "inventory.new_asset",
		// Use outside the approved list is worth a closer look than any new asset.
		severity: asset.approval === "not_approved" ? ("warning" as const) : ("info" as const),
		title: m.INVENTORY_ALERT_TITLE(type, asset.name),
		// No people or machines: alerts go to chat channels and email.
		body: m.INVENTORY_ALERT_BODY(asset.vendor, m.INVENTORY_APPROVAL_LABELS[asset.approval] || asset.approval),
		link: assetLink(asset.key),
		dedupeKey: `inventory:${asset.key}`,
		attributes: { assetType: asset.type, vendor: asset.vendor, approval: asset.approval },
	};
}

/** Decisions whose expiry fell in (since, now]. */
export function lapsedSince(assets: InventoryAsset[], since: Date, now: Date): InventoryAsset[] {
	return assets.filter((asset) => {
		if (!asset.decisionExpired || !asset.record?.decisionExpiresAt) return false;
		const at = Date.parse(asset.record.decisionExpiresAt);
		return at > since.getTime() && at <= now.getTime();
	});
}

/** Rejected assets with use recorded after `since`. */
export function rejectedSeenSince(assets: InventoryAsset[], since: Date): InventoryAsset[] {
	return assets.filter((asset) => asset.status === "rejected" && asset.active && !!asset.lastSeen && Date.parse(asset.lastSeen) > since.getTime());
}

function decisionAlerts(tenant: ScanTenant, assets: InventoryAsset[], since: Date, now: Date) {
	const m = getMessage();
	const base = { organisationId: tenant.organisationId, projectId: tenant.projectId, databaseConfigId: tenant.databaseConfigId };
	const typeOf = (asset: InventoryAsset) => m.INVENTORY_TYPE_LABELS[asset.type] || asset.type;
	const expired = lapsedSince(assets, since, now).map((asset) => {
		const status = asset.record?.statusOverride ?? "";
		return {
			...base,
			kind: "inventory.decision_expired",
			severity: "warning" as const,
			title: m.INVENTORY_ALERT_EXPIRED_TITLE(typeOf(asset), asset.name, (m.INVENTORY_STATUS_LABELS[status] || status).toLowerCase()),
			body: m.INVENTORY_ALERT_EXPIRED_BODY(m.INVENTORY_APPROVAL_LABELS[asset.approval] || asset.approval),
			link: assetLink(asset.key),
			dedupeKey: `inventory:expired:${asset.key}:${asset.record?.decisionExpiresAt}`,
			attributes: { assetType: asset.type, vendor: asset.vendor, status, approval: asset.approval },
		};
	});
	const rejected = rejectedSeenSince(assets, since).map((asset) => ({
		...base,
		kind: "inventory.rejected_in_use",
		severity: "warning" as const,
		title: m.INVENTORY_ALERT_REJECTED_TITLE(typeOf(asset), asset.name),
		// Counts only: alerts go to chat channels and email.
		body: m.INVENTORY_ALERT_REJECTED_BODY(asset.people.length + asset.reportedUsers, asset.machines.length),
		link: assetLink(asset.key),
		dedupeKey: `inventory:rejected:${asset.key}`,
		attributes: { assetType: asset.type, vendor: asset.vendor },
	}));
	return { expired: expired.slice(0, MAX_ALERTS_PER_RUN), rejected: rejected.slice(0, MAX_ALERTS_PER_RUN) };
}

export async function scanTenant(tenant: ScanTenant, now = new Date(), deps: ScanDeps = liveDeps): Promise<ScanResult> {
	const { databaseConfigId } = tenant;
	const report = await deps.inventory(databaseConfigId, now);
	const fresh = report.assets.filter((asset) => asset.active && !asset.record);
	const scan = await prisma.aiInventoryScan.findUnique({ where: { databaseConfigId } });

	if (!scan) {
		if (fresh.length) {
			await prisma.aiInventoryRecord.createMany({
				data: fresh.map((asset) => ({ databaseConfigId, assetKey: asset.key, detectedAt: now })),
				skipDuplicates: true,
			});
		}
		await prisma.aiInventoryScan.upsert({
			where: { databaseConfigId },
			create: { databaseConfigId, lastScanAt: now, lastNewAssets: 0 },
			update: { lastScanAt: now, lastNewAssets: 0 },
		});
		const lifecycle = await lifecycleStep(tenant, report, now, deps);
		return { databaseConfigId, baseline: true, newAssets: fresh.length, alerts: lifecycle && "alerts" in lifecycle ? lifecycle.alerts : 0, ...(lifecycle ? { lifecycle } : {}) };
	}

	const registered: InventoryAsset[] = [];
	for (const asset of fresh) {
		try {
			await prisma.aiInventoryRecord.create({ data: { databaseConfigId, assetKey: asset.key, detectedAt: now } });
			registered.push(asset);
		} catch (err) {
			// Another run registered it first, and raises its alert.
			if (!isUniqueViolation(err)) throw err;
		}
	}

	let alerts = 0;
	for (const asset of registered.slice(0, MAX_ALERTS_PER_RUN)) {
		await deps.emit(alertFor(tenant, asset));
		alerts += 1;
	}
	const rest = registered.length - MAX_ALERTS_PER_RUN;
	if (rest > 0) {
		const m = getMessage();
		await deps.emit({
			organisationId: tenant.organisationId,
			projectId: tenant.projectId,
			databaseConfigId,
			kind: "inventory.new_asset",
			severity: "info",
			title: m.INVENTORY_ALERT_MORE_TITLE(rest),
			link: "/compliance/ai-inventory",
			dedupeKey: `inventory:more:${now.toISOString().slice(0, 13)}`,
			attributes: { count: rest },
		});
		alerts += 1;
	}

	const decisions = decisionAlerts(tenant, report.assets, scan.lastScanAt, now);
	for (const alert of [...decisions.expired, ...decisions.rejected]) {
		await deps.emit(alert);
		alerts += 1;
	}

	const lifecycle = await lifecycleStep(tenant, report, now, deps);
	if (lifecycle && "alerts" in lifecycle) alerts += lifecycle.alerts;

	await prisma.aiInventoryScan.update({ where: { databaseConfigId }, data: { lastScanAt: now, lastNewAssets: registered.length } });
	return {
		databaseConfigId,
		baseline: false,
		newAssets: registered.length,
		alerts,
		expired: decisions.expired.length,
		rejectedInUse: decisions.rejected.length,
		...(lifecycle ? { lifecycle } : {}),
	};
}

/** Every database config that belongs to a project, scanned one after another. */
export async function runInventoryScan(now = new Date(), deps: ScanDeps = liveDeps): Promise<{ scanned: number; newAssets: number; alerts: number; failed: number; results: ScanResult[] }> {
	const configs = await prisma.databaseConfig.findMany({
		where: { projectId: { not: null } },
		select: { id: true, projectId: true, project: { select: { organisationId: true } } },
	});
	const results: ScanResult[] = [];
	for (const config of configs) {
		const organisationId = config.project?.organisationId;
		if (!config.projectId || !organisationId || !isValidTenantId(config.id)) continue;
		try {
			results.push(await scanTenant({ databaseConfigId: config.id, projectId: config.projectId, organisationId }, now, deps));
		} catch (err) {
			const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
			consoleLog(`AI inventory scan failed for ${config.id}: ${message}`);
			results.push({ databaseConfigId: config.id, baseline: false, newAssets: 0, alerts: 0, error: message });
		}
	}
	return {
		scanned: results.length,
		newAssets: results.reduce((sum, r) => sum + r.newAssets, 0),
		alerts: results.reduce((sum, r) => sum + r.alerts, 0),
		failed: results.filter((r) => r.error).length,
		results,
	};
}
