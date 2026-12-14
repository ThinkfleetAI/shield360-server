import { intendedLayers, type LayerResult, type RuleCompilation } from "./compile";
import { isThresholdRule, type SecurityRule } from "./model";

// SHIELD: security rules engine — one status per rule row, from what each
// layer compiled to, so a rule no layer enforces never looks active:
//
//   enforced       every layer that runs it enforces it (every app, for RASP)
//   partial        some layers or apps enforce it, others do not
//   report_only    it only counts (monitor), or the layers only report it
//   not_installed  a layer it needs is not there: no Edge instance serves
//                  these apps, the SDK with RASP is not reporting from them,
//                  or no cloud firewall connector is attached (port rules)
//   not_enforced   no layer can enforce it as written (the notes say why)
//   off            the rule is turned off
//
// "Not installed" (no layer present) is kept apart from "installed but only
// reporting" (a monitor WAF, a RASP check in monitor). `needs` names the
// layers that are missing, whatever the overall status. The SDK guard is
// configured in code and never compiled, so it never decides a status.
//
// SHIELD: Defend — counts once an app runs it (it fetched the policy). Not
// installed, it adds "needs Defend" only to a rule no other layer acts on
// (a rate limit on a path, a prompt-injection block): a rule Edge or RASP
// already enforces is not marked partial for a layer the customer never chose.
// Pure and client-safe.

export const ROW_STATUSES = ["enforced", "partial", "report_only", "not_installed", "not_enforced", "off"] as const;
export type RowStatus = (typeof ROW_STATUSES)[number];
// SHIELD: Edge firewall rules — edge_firewall: no Edge instance the rule is for runs the packet firewall.
export type NeededLayer = "edge" | "rasp" | "network" | "sdk_defend" | "edge_firewall";
export type RuleStatus = { status: RowStatus; needs: NeededLayer[] };

/** What the page knows about the environment's layers. raspKnown false: RASP settings could not be read (nothing is claimed about it). */
export type LayerPresence = { edgeInstances: number; raspKnown: boolean };

type Unit = "enforced" | "report_only" | "not_installed" | "not_enforced";

const has = (r: LayerResult, code: string) => r.notes.some((n) => n.code === code);

function edgeUnit(r: LayerResult, presence: LayerPresence): Unit | null {
	if (r.status === "not_applicable") return null;
	if (has(r, "edge_no_route")) return "not_installed";
	if ((r.status === "enforced" || r.status === "report_only") && presence.edgeInstances === 0) return "not_installed";
	return r.status;
}

/** SHIELD: network layer — no cloud firewall connector is "not installed", like a missing Edge or RASP. */
function networkUnit(r: LayerResult | undefined): Unit | null {
	if (!r || r.status === "not_applicable") return null;
	if (has(r, "network_no_connector")) return "not_installed";
	return r.status;
}

/** SHIELD: Edge firewall rules — no instance running Edge's firewall is "not installed", like a missing Edge. */
function edgeFirewallUnit(r: LayerResult | undefined): Unit | null {
	if (!r || r.status === "not_applicable") return null;
	if (has(r, "edge_firewall_no_instance")) return "not_installed";
	return r.status;
}

function raspUnit(r: LayerResult): Unit | null {
	if (r.status === "not_applicable") return null;
	if ((r.status === "enforced" || r.status === "report_only") && has(r, "rasp_not_reporting")) return "not_installed";
	return r.status;
}

/** The row's status for one app (null: every app the rule covers). */
export function ruleStatus(rule: SecurityRule, compiled: RuleCompilation | undefined, app: string | null, presence: LayerPresence): RuleStatus | null {
	if (!rule.enabled) return { status: "off", needs: [] };
	// SHIELD: one rules engine — a threshold rule is the threshold evaluator's: it acts through Edge's lists (challenge,
	// block) or alerts. Monitor mode only records; a challenge or block with no Edge instance is not installed.
	if (isThresholdRule(rule)) {
		const atEdge = rule.action.type === "block" || rule.action.type === "challenge";
		const noEdge = atEdge && presence.edgeInstances === 0;
		if (rule.trigger.mode === "monitor") return { status: "report_only", needs: noEdge ? ["edge"] : [] };
		return noEdge ? { status: "not_installed", needs: ["edge"] } : { status: "enforced", needs: [] };
	}
	if (!compiled) return null;
	const units: { layer: NeededLayer; unit: Unit }[] = [];
	const edge = edgeUnit(compiled.edge, presence);
	if (edge) units.push({ layer: "edge", unit: edge });
	const rasp = (app ? compiled.rasp.filter((r) => r.app === app) : compiled.rasp).map(raspUnit).filter((u): u is Unit => u !== null);
	for (const unit of rasp) units.push({ layer: "rasp", unit });
	const network = networkUnit(compiled.network);
	if (network) units.push({ layer: "network", unit: network });
	const edgeFirewall = edgeFirewallUnit(compiled.edgeFirewall);
	if (edgeFirewall) units.push({ layer: "edge_firewall", unit: edgeFirewall });
	const defend = compiled.defend;
	if (defend && (defend.status === "enforced" || defend.status === "report_only")) {
		if (!has(defend, "defend_not_installed")) units.push({ layer: "sdk_defend", unit: defend.status });
		else if (!units.length) units.push({ layer: "sdk_defend", unit: "not_installed" });
	} else if (defend?.status === "not_enforced" && !units.length) units.push({ layer: "sdk_defend", unit: "not_enforced" });
	// Written for RASP, and no app reports RASP at all: the layer is missing, not silent.
	if (!rasp.length && presence.raspKnown && rule.enforcedAt !== "edge" && intendedLayers(rule).includes("rasp")) units.push({ layer: "rasp", unit: "not_installed" });
	const needs = Array.from(new Set(units.filter((u) => u.unit === "not_installed").map((u) => u.layer)));
	const count = (u: Unit) => units.filter((x) => x.unit === u).length;
	let status: RowStatus;
	if (!units.length) status = "not_enforced";
	else if (count("enforced") === units.length) status = "enforced";
	else if (count("enforced")) status = "partial";
	else if (count("report_only")) status = "report_only";
	else if (count("not_installed")) status = "not_installed";
	else status = "not_enforced";
	return { status, needs };
}

export const ROW_STATUS_FILTERS = ["all", "enforced", "partial", "report_only", "nowhere"] as const;
export type RowStatusFilter = (typeof ROW_STATUS_FILTERS)[number];

export function matchesStatusFilter(s: RuleStatus | null, filter: RowStatusFilter): boolean {
	if (filter === "all") return true;
	if (!s) return false;
	if (filter === "nowhere") return s.status === "not_installed" || s.status === "not_enforced";
	return s.status === filter;
}
