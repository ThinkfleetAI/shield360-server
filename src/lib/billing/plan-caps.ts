import { isCloudEdition } from "@/lib/edition";
import type { ControlOutcome, PlanCap } from "@/lib/ingest-controls/engine";

// SHIELD: four-pillar billing — the neutral extension point the ingest
// entrance calls for the hosted Free plan's hard caps (lib/base316/plan-caps.ts).
//
// Only the hosted SaaS has plan caps, and only on Free. Everywhere else — the
// community edition, a self-hosted install — this answers null without
// loading any billing code: a self-hosted deployment is never capped by a
// plan. Never throws.

export type IngestPlanCap = { cap: PlanCap | null; settle: (outcome: ControlOutcome) => Promise<void> };

export async function ingestPlanCap(databaseConfigId: string, signal: "traces" | "logs" | "metrics"): Promise<IngestPlanCap | null> {
	if (!isCloudEdition()) return null;
	try {
		const { freeCapGate } = await import("@/lib/base316/plan-caps");
		return await freeCapGate(databaseConfigId, signal);
	} catch {
		return null;
	}
}
