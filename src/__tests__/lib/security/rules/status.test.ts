/**
 * @jest-environment node
 */
import type { LayerResult, RuleCompilation } from "@/lib/security/rules/compile";
import { parseRule, type SecurityRule } from "@/lib/security/rules/model";
import { matchesStatusFilter, ruleStatus } from "@/lib/security/rules/status";

// SHIELD: one status per rule row; a rule no layer enforces never looks active.

const rule = (raw: Record<string, unknown>): SecurityRule => {
	const p = parseRule({ id: "r1", name: "r", ...raw });
	if (!p.ok) throw new Error(p.problem);
	return p.rule;
};
const sqli = rule({ threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" } });
const lr = (layer: LayerResult["layer"], status: LayerResult["status"], notes: string[] = []): LayerResult => ({ layer, status, notes: notes.map((code) => ({ code }) as LayerResult["notes"][number]), outputs: [] });
const comp = (edge: LayerResult, rasp: (LayerResult & { app: string })[]): RuleCompilation => ({ id: "r1", edge, rasp, sdkGuard: lr("sdk_guard", "not_applicable"), network: lr("network", "not_applicable") });
const here = { edgeInstances: 1, raspKnown: true };

describe("rule row status", () => {
	it("enforced only when every layer that runs it enforces it", () => {
		expect(ruleStatus(sqli, comp(lr("edge", "enforced"), [{ ...lr("rasp", "enforced"), app: "a" }]), null, here)).toEqual({ status: "enforced", needs: [] });
		expect(ruleStatus(sqli, comp(lr("edge", "report_only"), [{ ...lr("rasp", "enforced"), app: "a" }]), null, here)?.status).toBe("partial");
	});

	it("keeps 'not installed' apart from 'installed but only reporting'", () => {
		const noEdge = ruleStatus(sqli, comp(lr("edge", "enforced"), []), null, { edgeInstances: 0, raspKnown: true });
		expect(noEdge).toEqual({ status: "not_installed", needs: ["edge", "rasp"] });
		const silent = ruleStatus(sqli, comp(lr("edge", "not_applicable"), [{ ...lr("rasp", "enforced", ["rasp_not_reporting"]), app: "a" }]), null, here);
		expect(silent).toEqual({ status: "not_installed", needs: ["rasp"] });
		const monitoring = ruleStatus(sqli, comp(lr("edge", "report_only"), [{ ...lr("rasp", "report_only"), app: "a" }]), null, here);
		expect(monitoring).toEqual({ status: "report_only", needs: [] });
		const noRoute = ruleStatus(sqli, comp(lr("edge", "not_enforced", ["edge_no_route"]), [{ ...lr("rasp", "enforced"), app: "a" }]), null, here);
		expect(noRoute).toEqual({ status: "partial", needs: ["edge"] });
	});

	it("a rule no layer can enforce is 'not enforced anywhere', and a turned-off rule is off", () => {
		const nowhere = ruleStatus(sqli, comp(lr("edge", "not_enforced", ["edge_no_source"]), [{ ...lr("rasp", "not_enforced", ["rasp_no_geo"]), app: "a" }]), null, here);
		expect(nowhere?.status).toBe("not_enforced");
		expect(matchesStatusFilter(nowhere, "nowhere")).toBe(true);
		expect(matchesStatusFilter(nowhere, "enforced")).toBe(false);
		expect(ruleStatus({ ...sqli, enabled: false }, undefined, null, here)?.status).toBe("off");
		expect(ruleStatus(sqli, undefined, null, here)).toBeNull();
	});

	it("an Edge-only rule never needs RASP; RASP is not claimed missing when its settings were not read", () => {
		const rate = rule({ threat: { kind: "rate", requestsPerSecond: 5, burst: 10 }, action: { type: "block" } });
		expect(ruleStatus(rate, comp(lr("edge", "enforced"), []), null, here)).toEqual({ status: "enforced", needs: [] });
		expect(ruleStatus(sqli, comp(lr("edge", "enforced"), []), null, { edgeInstances: 1, raspKnown: false })).toEqual({ status: "enforced", needs: [] });
	});

	it("for one app, only that app's RASP result counts", () => {
		const c = comp(lr("edge", "not_applicable"), [
			{ ...lr("rasp", "enforced"), app: "a" },
			{ ...lr("rasp", "enforced", ["rasp_not_reporting"]), app: "b" },
		]);
		expect(ruleStatus(sqli, c, "a", here)?.status).toBe("enforced");
		expect(ruleStatus(sqli, c, "b", here)?.status).toBe("not_installed");
		expect(ruleStatus(sqli, c, null, here)).toEqual({ status: "partial", needs: ["rasp"] });
	});

	// SHIELD: network layer — a port rule without a cloud firewall connector is not installed, like a missing Edge or RASP.
	it("a port rule needs a cloud firewall connector, and counts as enforced once one enforces it", () => {
		const ssh = rule({ threat: { kind: "port", protocol: "tcp", fromPort: 22 }, action: { type: "block" } });
		const noConnector: RuleCompilation = { ...comp(lr("edge", "not_applicable"), []), network: lr("network", "not_enforced", ["network_no_connector"]) };
		const s = ruleStatus(ssh, noConnector, null, here);
		expect(s).toEqual({ status: "not_installed", needs: ["network"] });
		expect(matchesStatusFilter(s, "nowhere")).toBe(true);
		expect(ruleStatus(ssh, { ...noConnector, network: lr("network", "enforced") }, null, here)).toEqual({ status: "enforced", needs: [] });
		// A partial deny the security group cannot express is "not enforced", not "not installed".
		expect(ruleStatus(ssh, { ...noConnector, network: lr("network", "not_enforced", ["network_sg_no_deny"]) }, null, here)).toEqual({ status: "not_enforced", needs: [] });
		// Edge and RASP never claim a port rule needs them.
		expect(ruleStatus(ssh, noConnector, null, { edgeInstances: 0, raspKnown: true })?.needs).toEqual(["network"]);
	});
});
