/**
 * @jest-environment node
 *
 * SHIELD: client type — the rules-engine source: parsed strictly, compiled to
 * Defend (which classifies the client), never read as "anyone" by Edge, RASP
 * or the network layer.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
import { compileAll, compileDefend, compileEdge, compileRaspForApp } from "@/lib/security/rules/compile";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { emptyGroups, parseRule } from "@/lib/security/rules/model";
import { sourceMatches } from "@/lib/security/rules/evaluate";

const rule = (raw: Record<string, unknown>) => parseRule({ id: "r1", name: "r", ...raw });
const ai = { kind: "client_type", clientTypes: ["suspected_ai_agent"] };

it("parses client types strictly and only with HTTP threats", () => {
	expect(rule({ threat: { kind: "any_request" }, source: ai, action: { type: "block" } }).ok).toBe(true);
	expect(rule({ threat: { kind: "any_request" }, source: { kind: "client_type", clientTypes: [] }, action: { type: "block" } })).toMatchObject({ ok: false, problem: "client_type" });
	expect(rule({ threat: { kind: "any_request" }, source: { kind: "client_type", clientTypes: ["robot"] }, action: { type: "block" } })).toMatchObject({ ok: false });
	expect(rule({ threat: { kind: "port", protocol: "tcp", fromPort: 22, toPort: 22 }, source: ai, action: { type: "block" } })).toMatchObject({ ok: false });
});

it("compiles to Defend and is refused, never widened, by Edge and RASP", () => {
	const p = rule({ threat: { kind: "any_request" }, source: ai, target: { paths: ["/admin"] }, action: { type: "block" } });
	if (!p.ok) throw new Error(p.problem);
	const set = { rules: [p.rule], groups: emptyGroups() };
	const defend = compileDefend(set, { ourPeople: [], installedApps: ["shop"] });
	expect(defend.rules[0]).toMatchObject({ id: "r1", action: "block", clientTypes: ["suspected_ai_agent"], paths: ["/admin"] });
	expect(defend.results.r1.status).toBe("enforced");
	const edge = compileEdge(set, { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] });
	expect(edge.results.r1).toMatchObject({ status: "not_enforced", notes: [{ code: "edge_no_client_type" }] });
	expect(edge.edge.deny).toEqual([]);
	const rasp = compileRaspForApp(set, { app: "shop", mode: "block", attacks: {}, enabled: true, killSwitch: false, active: true });
	expect(rasp.results.r1.status).not.toBe("enforced");
	expect(rasp.rasp.customRules).toEqual([]);
	expect(compileAll(set, { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] }, []).rules[0].network?.status ?? "not_applicable").toBe("not_applicable");
});

it("a sample matches only when it carries a listed type", () => {
	const source = { kind: "client_type" as const, clientTypes: ["suspected_ai_agent" as const] };
	const s = { app: "shop", path: "/", method: "GET", ip: "203.0.113.1" };
	expect(sourceMatches(source, s)).toBe(false);
	expect(sourceMatches(source, { ...s, clientType: "suspected_ai_agent" })).toBe(true);
});
