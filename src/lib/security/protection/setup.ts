import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import type { ProtectionOverview, ProtectionRasp, ProtectionRoute } from "./shared";

// SHIELD: protection setup — the WAF and RASP setup checklists, step by step
// across the environment: put the layer in, watch it in monitor, then block.
// A step is done only when a report proves it, never because a setting says
// so; "unknown" when the caller's role or a failed read hides the evidence.
// Pure and client-safe.

export type SetupState = "done" | "todo" | "unknown";
export type WafSetupStep = "install" | "monitor" | "block";
export type RaspSetupStep = "sdk" | "monitor" | "block";

export type WafSetup = Record<WafSetupStep, SetupState> & { unenrolled: string[] };
export type RaspSetup = Record<RaspSetupStep, SetupState> & { blockApp: string | null };

const state = (known: boolean, done: boolean): SetupState => (done ? "done" : known ? "todo" : "unknown");

const reachable = (r: ProtectionRoute) => r.apply !== "not_reachable" && r.apply !== "not_enrolled";
const reporting = (r: ProtectionRasp) => r.apply !== null && r.apply !== "not_reachable";

/** The Edge firewall: installed and enrolled, reporting in monitor, blocking somewhere. */
export function wafSetup(protection: ProtectionOverview | null, instances: EdgeInstanceRow[] | null): WafSetup {
	const wafKnown = Boolean(protection && !protection.restricted.includes("waf") && !protection.unavailable.includes("waf"));
	const routes = wafKnown ? (protection?.apps ?? []).flatMap((a) => a.waf?.routes ?? []).filter(reachable) : [];
	const active = Boolean(instances?.some((i) => i.status === "active"));
	return {
		install: state(Boolean(instances) || wafKnown, active || routes.length > 0),
		monitor: state(wafKnown, routes.some((r) => r.mode === "monitor" || r.mode === "block" || r.mode === "mixed")),
		block: state(wafKnown, routes.some((r) => r.mode === "block")),
		unenrolled: (protection?.unenrolled ?? []).map((u) => u.name),
	};
}

/** Runtime protection: the SDK reporting, on in monitor, blocking somewhere. */
export function raspSetup(protection: ProtectionOverview | null): RaspSetup {
	const known = Boolean(protection && !protection.restricted.includes("runtime") && !protection.unavailable.includes("runtime"));
	const apps = known ? (protection?.apps ?? []).filter((a) => a.rasp && reporting(a.rasp)) : [];
	const on = apps.filter((a) => a.rasp?.effective !== "off" && a.rasp?.effective !== "none");
	const blocks = (effective: string | undefined) => effective === "block" || effective === "partial";
	return {
		sdk: state(known, apps.length > 0),
		monitor: state(known, on.length > 0),
		block: state(known, on.some((a) => blocks(a.rasp?.effective))),
		// The app to switch first: the one monitor let the most through.
		blockApp: [...on].filter((a) => !blocks(a.rasp?.effective)).sort((a, b) => b.wouldBlock24h - a.wouldBlock24h)[0]?.app ?? null,
	};
}

export const setupDone = (steps: SetupState[]) => steps.filter((s) => s === "done").length;
