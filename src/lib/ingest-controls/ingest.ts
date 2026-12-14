import type { OtlpSignal } from "@/lib/platform/otlp/decode";
import { applyControls, compileControls } from "@/lib/ingest-controls/engine";
import { alertCaps, capUsageReader, controlsFor, recordOutcome } from "@/lib/ingest-controls/store";
import { ingestPlanCap } from "@/lib/billing/plan-caps";
import { consoleLog } from "@/utils/log";

// SHIELD: ingest caps — the step every OTLP entrance runs (the API-key route,
// the device route and the platform's own write, through ingestOtlp and
// forwardRetainedToCollector), right after spam filters and before data
// retention, enrichment and storage. So what a cap or sampling drops is never
// stored or metered against the allowance, and the usage meter counts what
// entered, what was kept and what each control did, per service and day.
//
// Always counts (the usage meter); changes nothing until the environment has
// a cap or a label rule, or (hosted Free plan) the month's allowance is used. Never throws: controls that cannot be read or run
// leave the request as it came.

/** Resource attribute on requests forwarded to the bundled collector once controlled here, so it does not apply its own caps again. */
export const CONTROLLED_MARKER = "shield360.ingest.controlled";

const EMPTY = compileControls([], []);

type Obj = Record<string, unknown>;

function markControlled(signal: OtlpSignal, request: Obj): void {
	const key = signal === "traces" ? "resourceSpans" : signal === "logs" ? "resourceLogs" : "resourceMetrics";
	for (const r of Array.isArray(request[key]) ? (request[key] as Obj[]) : []) {
		if (!r || typeof r !== "object") continue;
		const resource = (r.resource && typeof r.resource === "object" ? r.resource : (r.resource = {})) as Obj;
		const attributes = Array.isArray(resource.attributes) ? (resource.attributes as Obj[]) : (resource.attributes = []) as Obj[];
		if (!attributes.some((a) => a?.key === CONTROLLED_MARKER)) attributes.push({ key: CONTROLLED_MARKER, value: { boolValue: true } });
	}
}

export async function applyIngestControls(databaseConfigId: string, signal: OtlpSignal, request: Obj, options: { markForCollector?: boolean } = {}): Promise<void> {
	try {
		// SHIELD: four-pillar billing — the hosted Free plan's monthly cap (null everywhere else).
		const [controls, plan] = await Promise.all([controlsFor(databaseConfigId), ingestPlanCap(databaseConfigId, signal)]);
		const before = controls ? await capUsageReader(databaseConfigId, controls.caps) : () => 0;
		const outcome = applyControls(controls?.compiled ?? EMPTY, signal, request, before, plan?.cap ?? null);
		recordOutcome(databaseConfigId, outcome);
		if (plan) void plan.settle(outcome).catch(() => undefined);
		if (controls) {
			if (options.markForCollector) markControlled(signal, request);
			void alertCaps(databaseConfigId, controls, before, outcome);
		}
	} catch (err) {
		consoleLog(`Ingest caps did not run: ${err instanceof Error ? err.name : "error"}`);
	}
}
