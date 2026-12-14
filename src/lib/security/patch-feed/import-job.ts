import { withLease } from "@/lib/scheduler/lease";
import { getAdvisories } from "./effective";
import { knownCveImportEnabled, runKnownCveImport, type ImportDeps } from "./import-run";
import { prismaImportStore } from "./import-store";

// SHIELD: virtual patching — the scheduled advisory import, on one worker at
// a time (a lease), and only when SHIELD360_KNOWN_CVE_IMPORT is on.
//
// SHIELD: CVE impact reports — once the day's advisories and signals are
// stored, detection runs in the same lease over the package versions the
// import read per environment (lib/reports/cve-impact/detect-run.ts), so it
// adds no ClickHouse read of its own. Its counts are in the result.

const LEASE_TTL_MS = 30 * 60 * 1000;

export async function runKnownCveImportForAll(deps: Partial<ImportDeps> = {}) {
	if (!knownCveImportEnabled(deps.env)) return { skipped: "The Known CVEs advisory import is off (SHIELD360_KNOWN_CVE_IMPORT)." };
	const bundledCves = getAdvisories().flatMap((a) => [a.id, ...a.aliases]).filter((id) => id.toUpperCase().startsWith("CVE-"));
	const leased = await withLease("virtual-patching:known-cve-import", LEASE_TTL_MS, async () => {
		const { componentCollector, detectCveImpactsForAll } = await import("@/lib/reports/cve-impact/detect-run");
		const collector = componentCollector();
		const result = await runKnownCveImport({
			store: prismaImportStore,
			bundledCves,
			...deps,
			onComponents: (tenantId, refs) => {
				collector.collect(tenantId, refs);
				deps.onComponents?.(tenantId, refs);
			},
		});
		const impacts = await detectCveImpactsForAll(collector.components, deps.now ?? new Date()).catch(() => null);
		return { ...result, impacts };
	});
	return leased.ran ? leased.result : { skipped: "A Known CVEs advisory import is already in progress." };
}
