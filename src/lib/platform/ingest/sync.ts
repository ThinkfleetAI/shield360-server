import { getDBConfigByIdInternal } from "@/lib/db-config";
import { isBundledCollectorDatabase } from "@/lib/platform/collector/bundled";
import { renderCollectorRemoteConfig } from "./collector-config";
import { fetchFleetState, pushFleetConfig, type FleetAgentStatus, type PushOutcome } from "./opamp";
import { getIngestPipelinePolicy } from "./pipeline";
// SHIELD: data retention — the collector's content stage follows the setting.
import { readContentPolicy } from "@/lib/platform/retention/store";
import { STRICTEST_DATA_RETENTION } from "@/lib/platform/retention/model";
// SHIELD: the guard fingerprint key, for the collector's e-mail tokens.
import { getGuardFingerprintKey } from "@/lib/platform/collector/policy";

// Keeping the collector in step with the ingest pipeline settings.
//
// Only the database the bundled collector writes to has a collector to keep
// in step; every other tenant's telemetry is written by the platform, which
// reads the same policy directly. So a save for the bundled database renders
// the policy as collector configuration and hands it to the OpAMP server,
// and the answer carries what each collector made of it.

export type CollectorPipelineState =
	| { applies: false }
	| {
			applies: true;
			reachable: boolean;
			agents: FleetAgentStatus[];
			pushed?: PushOutcome;
	  };

async function isBundled(databaseConfigId: string): Promise<boolean> {
	const database = await getDBConfigByIdInternal({ id: databaseConfigId });
	return Boolean(database && isBundledCollectorDatabase(database));
}

/** What the collectors hold now, for the database config's settings page. */
export async function collectorPipelineState(databaseConfigId: string): Promise<CollectorPipelineState> {
	if (!(await isBundled(databaseConfigId))) return { applies: false };
	const state = await fetchFleetState();
	if (!state) return { applies: true, reachable: false, agents: [] };
	return { applies: true, reachable: true, agents: state.agents };
}

/** Renders the saved policy and sends it to every collector. */
export async function syncCollectorPipeline(databaseConfigId: string): Promise<CollectorPipelineState> {
	if (!(await isBundled(databaseConfigId))) return { applies: false };
	const policy = await getIngestPipelinePolicy(databaseConfigId);
	// A setting that cannot be read is pushed as the strictest.
	// SHIELD: cost per end customer — and the customer id setting, which is
	// pushed as unknown (neither id kept) when it cannot be read.
	const { retention, customerIdentity } = await readContentPolicy(databaseConfigId)
		.then((p) => ({ retention: p.settings, customerIdentity: p.customerIdentity }))
		.catch(() => ({ retention: { ...STRICTEST_DATA_RETENTION }, customerIdentity: undefined }));
	// Without a key the collector writes [email] rather than [email:fp_…].
	const fingerprintKey = await getGuardFingerprintKey(databaseConfigId).catch(() => "");
	// SHIELD: ingest caps — the environment's caps and label rules (none when they cannot be read).
	const { listCaps, listLabelRules } = await import("@/lib/ingest-controls/store");
	const ingestControls = await Promise.all([listCaps(databaseConfigId), listLabelRules(databaseConfigId)])
		.then(([caps, labels]) => ({ caps, labels }))
		.catch(() => undefined);
	const pushed = await pushFleetConfig(renderCollectorRemoteConfig(policy, retention, fingerprintKey, customerIdentity, ingestControls));
	const state = await fetchFleetState();
	return {
		applies: true,
		reachable: pushed.ok || state !== null,
		agents: state?.agents ?? [],
		pushed,
	};
}

/**
 * SHIELD: data retention. After a change, pushes the setting to the collector
 * for whichever of these environments the bundled collector serves. Best
 * effort: a collector that cannot be reached keeps storing no content (its
 * default) until it can.
 */
export async function syncRetentionToCollector(databaseConfigIds: string[]): Promise<void> {
	for (const id of databaseConfigIds) {
		try {
			if (await isBundled(id)) await syncCollectorPipeline(id);
		} catch {
			// Reported on the ingest pipeline page; not a reason to fail the save.
		}
	}
}
