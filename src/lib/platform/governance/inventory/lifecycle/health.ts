import prisma from "@/lib/prisma";
import { toIso } from "../assemble";
import type { EvidenceSource, InventoryAsset, InventoryReport } from "../types";
import { DECLARED_SOURCES, type SourceHealth } from "./model";

// Inventory lifecycle — is each source that reports assets healthy now?
//
// An asset that stops being reported is vanished only when the source that
// reported it is known to be working; otherwise it is unknown. A source is
// unhealthy when:
//
//   any source       sources.ts could not read it this run (`unavailable`)
//   collector rows   the device that reported the asset is revoked or has not
//                    reported for SOURCE_SILENT_HOURS (the collector_silent
//                    alert rule's default), or — when no device is known — no
//                    device reports at all
//   traces           no application or agent has sent traces for
//                    SOURCE_SILENT_HOURS: the pipeline, not each application,
//                    is presumed down
//   connector        no spend connector has billed anything for
//                    CONNECTOR_STALE_DAYS (billing lags by a day or two)
//
// Declared sources (the agent gateway, subscriptions, the vendor key list)
// list what is configured; they are healthy whenever they can be read.

export const SOURCE_SILENT_HOURS = 24;
export const CONNECTOR_STALE_DAYS = 3;
const HOUR_MS = 3_600_000;

/** The names sources.ts reports in `unavailable`, and the evidence sources each one feeds. */
export const UNAVAILABLE_SOURCES: Record<string, EvidenceSource[]> = {
	usage: ["collector_usage"],
	apps: ["app_activity"],
	websites: ["site_activity"],
	"approved websites": ["site_activity"],
	network: ["network"],
	telemetry: ["traces"],
	gateway: ["gateway"],
	subscriptions: ["subscription"],
	connectors: ["connector"],
	keys: ["vendor_keys"],
	"m365 copilot": ["m365_copilot"],
	// SHIELD: AI software inventory.
	"installed software": ["installed"],
};

const ALL_SOURCES: EvidenceSource[] = ["collector_usage", "app_activity", "site_activity", "network", "traces", "gateway", "subscription", "connector", "vendor_keys", "m365_copilot", "installed"];

export type DeviceRow = { id: string; hostname: string; lastSeenAt: Date | null; enrolledAt: Date | null; revokedAt: Date | null };

export async function loadDevices(databaseConfigId: string): Promise<DeviceRow[]> {
	return prisma.collectorDevice.findMany({
		where: { databaseConfigId },
		select: { id: true, hostname: true, lastSeenAt: true, enrolledAt: true, revokedAt: true },
	});
}

const deviceReporting = (device: DeviceRow, since: Date) => {
	if (device.revokedAt) return false;
	const last = device.lastSeenAt ?? null;
	return !!last && last >= since;
};

/** The newest `last` of any asset's evidence from a source. */
function newestFrom(assets: InventoryAsset[], source: EvidenceSource): Date | null {
	let newest: string | null = null;
	for (const asset of assets) {
		for (const e of asset.evidence) {
			if (e.source !== source) continue;
			const at = toIso(e.last);
			if (at && (!newest || at > newest)) newest = at;
		}
	}
	return newest ? new Date(newest) : null;
}

export function computeSourceHealth(report: Pick<InventoryReport, "assets" | "unavailable">, devices: DeviceRow[], now: Date): SourceHealth {
	const silentSince = new Date(now.getTime() - SOURCE_SILENT_HOURS * HOUR_MS);
	const sources: Partial<Record<EvidenceSource, boolean>> = Object.fromEntries(ALL_SOURCES.map((s) => [s, true]));
	for (const name of report.unavailable ?? []) for (const source of UNAVAILABLE_SOURCES[name] ?? []) sources[source] = false;

	const traces = newestFrom(report.assets, "traces");
	if (!traces || traces < silentSince) sources.traces = false;
	const billed = newestFrom(report.assets, "connector");
	if (!billed || billed.getTime() < now.getTime() - CONNECTOR_STALE_DAYS * 24 * HOUR_MS) sources.connector = false;

	const deviceHealth: Record<string, boolean> = {};
	for (const device of devices) deviceHealth[device.id] = deviceReporting(device, silentSince);
	return { sources, devices: deviceHealth, anyDeviceReporting: Object.values(deviceHealth).some(Boolean) };
}

const MAX_DEVICES = 50;

/** The collector devices behind an asset's machines, by host name (ids only: names are not stored). */
export function devicesFor(machines: string[], devices: DeviceRow[]): string[] {
	if (!machines.length || !devices.length) return [];
	const wanted = new Set(machines.map((m) => m.trim().toLowerCase()).filter(Boolean));
	return devices
		.filter((d) => wanted.has((d.hostname || "").trim().toLowerCase()))
		.map((d) => d.id)
		.sort()
		.slice(0, MAX_DEVICES);
}

/**
 * When an asset was last seen as far as the lifecycle is concerned: now, for
 * one a declared source lists; its last evidence otherwise. Null for a
 * register entry with no evidence in the lookback period.
 */
export function observedAt(asset: Pick<InventoryAsset, "active" | "evidence" | "lastSeen">, now: Date): Date | null {
	if (!asset.active) return null;
	if (asset.evidence.some((e) => (DECLARED_SOURCES as readonly string[]).includes(e.source))) return now;
	const last = toIso(asset.lastSeen);
	return last ? new Date(last) : null;
}
