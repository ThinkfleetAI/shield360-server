import { readEbpfMap } from "@/lib/apm/ebpf-store";
import type { Exposure } from "@/lib/security/patch-feed/exposure";
import { consoleLog } from "@/utils/log";
import { CONTAINMENT_LAYER } from "./containment";
import { policyViews, readPolicies } from "./containment-store";
import type { Listener } from "./edge-shield";
import { isOsAsset, osFlowKey, withOsLayer, type OsLayerContext } from "./os-layer";

// SHIELD: virtual patching, OS layer — the reads behind each OS package
// asset's OS layer (os-layer.ts), done only when an exposure has one: the
// environment's containment policies (Postgres) and the services' listeners
// from the service map (the tenant's own ClickHouse, last 24 h). A part that
// cannot be read is unknown, never shown as off or shielded.

export const LISTENER_WINDOW_MS = 24 * 3_600_000;

export async function readOsLayer(
	databaseConfigId: string,
	exposures: Exposure[],
	appRoutes: Record<string, string[]> | null,
	flows: { advisory: string; asset: string; layer: string }[],
	now = new Date()
): Promise<Exposure[]> {
	if (!exposures.some((e) => e.assets.some(isOsAsset))) return exposures;
	const [policies, listeners] = await Promise.all([
		readPolicies(databaseConfigId).then(policyViews, (err) => {
			consoleLog(`Known CVEs: containment unavailable (${err instanceof Error ? err.name : "error"})`);
			return null;
		}),
		readEbpfMap(databaseConfigId, new Date(now.getTime() - LISTENER_WINDOW_MS), now).then(
			(map) => {
				const out: Record<string, Listener[]> = {};
				for (const s of map.services) {
					if (!s.service || !s.listen.length) continue;
					(out[s.service] ??= []).push(...s.listen.map((l) => ({ ip: l.ip, port: l.port })));
				}
				return out;
			},
			() => null
		),
	]);
	const ctx: OsLayerContext = {
		appRoutes,
		listeners,
		policies,
		flows: new Set(flows.filter((f) => f.layer === CONTAINMENT_LAYER).map((f) => osFlowKey(f.advisory, f.asset))),
	};
	return withOsLayer(exposures, ctx, now);
}
