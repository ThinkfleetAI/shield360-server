import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import type { AppScope } from "@/lib/platform/governance/controls/types";

// SHIELD: compliance per app — which inventory assets are apps, and the scope
// one of them is read under.
//
// Pure and client-safe. An app is an application or agent the AI inventory
// lists because it sends traces (an `otel:` key from shield360_agents_summary):
// a service an organisation builds on the SDK or OpenTelemetry. Its service
// name is the one its traces evidence carries. A coding agent is a tool, not
// an app, and is never listed.

export const APP_ASSET_TYPES = ["application", "agent"] as const;

/** The key's shape: `otel:` and the agent key. Anything else is refused before any read. */
export function isAppKey(value: unknown): value is string {
	return isAssetKey(value) && value.startsWith("otel:");
}

/** The service name the app's spans carry, from its traces evidence. Empty when it has none. */
export function serviceNameOf(asset: Pick<InventoryAsset, "evidence">): string {
	return asset.evidence.find((e) => e.source === "traces" && e.name)?.name ?? "";
}

export function isApp(asset: Pick<InventoryAsset, "key" | "type" | "evidence">): boolean {
	return isAppKey(asset.key) && (APP_ASSET_TYPES as readonly string[]).includes(asset.type) && !!serviceNameOf(asset);
}

export function appScopeOf(asset: Pick<InventoryAsset, "key" | "name" | "evidence">): AppScope {
	return { kind: "app", assetKey: asset.key, serviceName: serviceNameOf(asset), name: asset.name };
}

/** One row of the app list: what the register says, without people or machines. */
export type AppListRow = {
	key: string;
	name: string;
	serviceName: string;
	type: string;
	active: boolean;
	lastSeen: string | null;
	status: string;
	owner: string;
	riskRating: string | null;
	riskTier: string | null;
};

export function appRows(assets: InventoryAsset[]): AppListRow[] {
	return assets
		.filter(isApp)
		.map((a) => ({
			key: a.key,
			name: a.name,
			serviceName: serviceNameOf(a),
			type: a.type,
			active: a.active,
			lastSeen: a.lastSeen,
			status: a.status,
			owner: a.record?.owner ?? "",
			riskRating: a.record?.riskRating ?? null,
			riskTier: a.aiSystem?.effectiveRisk ?? null,
		}))
		.sort((x, y) => Number(y.active) - Number(x.active) || x.name.localeCompare(y.name));
}
