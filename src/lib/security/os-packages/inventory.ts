import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { appNameOf } from "@/lib/security/app-identity";
import { isOsEcosystem } from "./ecosystems";

// SHIELD: OS package inventory — the controller's report of the operating-system
// packages installed on its host and in each container it sees
// (shield360-controller/internal/osinventory), as it arrives on the poll
// (`os_inventory`), checked and bounded, and turned into the package records
// Known CVEs reads (shield360.rasp.component, the same records the SDKs send
// for language packages). Everything in the body is untrusted input: every
// field is coerced, clipped and checked, and anything malformed is dropped,
// never stored.
//
// A target is the host itself ("host:<node>") or a workload, named by the
// controller the way it names the workload everywhere else (its service
// name), so a container's OS packages and its app's npm packages show under
// the same app on Known CVEs. Each package is the name and version
// advisories use (the source package on Debian and Ubuntu, the origin on
// Alpine), in its OS ecosystem with release ("debian:12").

export const MAX_TARGETS = 200;
export const MAX_PACKAGES_PER_TARGET = 5000;
export const MAX_PACKAGES_TOTAL = 50_000;

const NAME = /^[A-Za-z0-9][A-Za-z0-9.+_~-]{0,127}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_~:-]{0,63}$/;

export type OsPackage = { name: string; version: string };
export type OsTarget = { app: string; ecosystem: string; packages: OsPackage[] };

/** The report's targets, checked and bounded; an absent or malformed report is none. */
export function parseOsInventory(raw: unknown): OsTarget[] {
	if (!Array.isArray(raw)) return [];
	const out: OsTarget[] = [];
	let total = 0;
	for (const t of raw.slice(0, MAX_TARGETS)) {
		if (!t || typeof t !== "object") continue;
		const r = t as Record<string, unknown>;
		const app = appNameOf(r.target);
		const ecosystem = typeof r.ecosystem === "string" ? r.ecosystem.trim() : "";
		if (!app || !isOsEcosystem(ecosystem) || !Array.isArray(r.packages)) continue;
		const seen = new Set<string>();
		const packages: OsPackage[] = [];
		for (const p of r.packages.slice(0, MAX_PACKAGES_PER_TARGET)) {
			if (total >= MAX_PACKAGES_TOTAL) break;
			const name = typeof (p as { name?: unknown })?.name === "string" ? (p as { name: string }).name.trim() : "";
			const version = typeof (p as { version?: unknown })?.version === "string" ? (p as { version: string }).version.trim() : "";
			if (!NAME.test(name) || !VERSION.test(version)) continue;
			const key = `${name}\u0000${version}`;
			if (seen.has(key)) continue;
			seen.add(key);
			packages.push({ name, version });
			total += 1;
		}
		if (packages.length) out.push({ app, ecosystem, packages });
	}
	return out;
}

/** The package records for the targets, as collector events (lib/platform/collector/ingest.ts). */
export function osInventoryEvents(targets: OsTarget[], at: Date): { name: string; time: string; attrs: Record<string, string> }[] {
	const time = at.toISOString();
	return targets.flatMap((t) =>
		t.packages.map((p) => ({
			name: COLLECTOR_EVENTS.raspComponent,
			time,
			attrs: {
				"shield360.rasp.app": t.app,
				"shield360.rasp.component.ecosystem": t.ecosystem,
				"shield360.rasp.component.name": p.name,
				"shield360.rasp.component.version": p.version,
			},
		}))
	);
}
