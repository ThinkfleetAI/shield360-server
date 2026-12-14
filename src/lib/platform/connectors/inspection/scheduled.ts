import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { savedInspectionSettings } from "./connectors";
import { DEFAULT_INSPECTION_TYPE, runInspection } from "./run";

// SHIELD: sensitive-data inspection on a schedule.
//
// The Sensitive Data page runs a scan when someone presses Scan. That leaves
// anything typed into an instrumented app unchecked until then, so the live
// traffic map and alerts never see it. This runs the same scan every few
// minutes over the last few minutes of every project database.
//
// Only the built-in detector runs here: it works in this process and sends
// nothing anywhere. A vendor connector, which may send content off the
// premises, is only ever run by a person. Overlapping windows are safe: a
// finding is keyed by what matched where, not by which scan found it.

const DEFAULT_LOOKBACK_MINUTES = 10;
/** Spans read per project per run; the busiest projects are sampled, newest first. */
const SPAN_LIMIT = 5000;

export async function runScheduledInspection(now = new Date()): Promise<{ tenants: number; findings: number; failed: number }> {
	const lookback = Number(process.env.INSPECTION_SCAN_LOOKBACK_MINUTES) || DEFAULT_LOOKBACK_MINUTES;
	const window = { start: new Date(now.getTime() - lookback * 60_000), end: now };
	const configs = await prisma.databaseConfig.findMany({ where: { projectId: { not: null } }, select: { id: true } });
	let findings = 0;
	let failed = 0;
	// SHIELD: product modules — sensitive-data scans are Security's.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const { id } of configs) {
		if (!(await gate.allowsConfig(id))) continue;
		try {
			const result = await runInspection({
				tenantId: id,
				window,
				connectorType: DEFAULT_INSPECTION_TYPE,
				settings: await savedInspectionSettings(id, DEFAULT_INSPECTION_TYPE),
				limit: SPAN_LIMIT,
			});
			findings += result.findingsWritten;
		} catch (err) {
			failed += 1;
			consoleLog(`scheduled inspection failed for a tenant: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	return { tenants: configs.length, findings, failed };
}
