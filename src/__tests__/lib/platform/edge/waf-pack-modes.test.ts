import { edgeWafPolicy, WAF_PACK_MODES_CAPABILITY } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf, parseEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { applyEdge, compileEdge } from "@/lib/security/rules/compile";
import { emptyRuleSet, parseRuleSet } from "@/lib/security/rules/model";

// SHIELD: virtual patching — a mode per Edge rule pack (cli/internal/edge/pack_modes.go):
// the rule set's groups.packModes reach the edgeWaf section only for an Edge that reads them.

describe("Edge pack modes", () => {
	const waf = () => ({ ...parseEdgeWaf({ defaults: { enabled: true, mode: "block" }, rulePacks: ["log4shell", "spring4shell"] })!, packModes: { log4shell: "monitor" as const, spring4shell: "block" as const } });

	it("sends pack modes to an Edge that reads them, versioned by content", () => {
		expect(WAF_PACK_MODES_CAPABILITY).toBe("waf.pack_modes");
		const p = edgeWafPolicy(waf(), { packModes: true })! as { rulePacks: { id: string }[]; packModes: unknown; version: string };
		expect(p.rulePacks.map((x) => x.id)).toEqual(["log4shell", "spring4shell"]);
		expect(p.packModes).toEqual({ log4shell: "monitor", spring4shell: "block" });
		const blocking = edgeWafPolicy({ ...waf(), packModes: { log4shell: "block", spring4shell: "block" } }, { packModes: true })!;
		expect(blocking.version).not.toBe(p.version);
	});

	it("leaves a monitor pack out for an Edge that does not read modes, rather than send it blocking", () => {
		const p = edgeWafPolicy(waf())! as { rulePacks: { id: string }[] };
		expect(p.rulePacks.map((x) => x.id)).toEqual(["spring4shell"]);
		expect(p).not.toHaveProperty("packModes");
		expect(edgeWafPolicy(waf(), { packModes: false })).toEqual(p);
	});

	it("changes nothing for packs without a mode (no packModes key, same version)", () => {
		const s = parseEdgeWaf({ defaults: { enabled: true, mode: "block" }, rulePacks: ["log4shell"] })!;
		expect(edgeWafPolicy(s, { packModes: true })).toEqual(edgeWafPolicy(s));
		expect(edgeWafPolicy(s, { packModes: true })).not.toHaveProperty("packModes");
		// A mode for a pack that is off is not sent.
		expect(edgeWafPolicy({ ...s, packModes: { spring4shell: "monitor" } }, { packModes: true })).not.toHaveProperty("packModes");
	});

	it("reads pack modes from the rule set's groups, refusing anything else", () => {
		const ok = parseRuleSet({ rules: [], groups: { packs: { log4shell: true }, packModes: { log4shell: "monitor" } } });
		expect(ok).toMatchObject({ ok: true, set: { groups: { packs: { log4shell: true }, packModes: { log4shell: "monitor" } } } });
		expect(parseRuleSet({ rules: [], groups: { packModes: { log4shell: "off" } } })).toMatchObject({ ok: false });
		expect(parseRuleSet({ rules: [], groups: { packModes: { "Bad Id": "monitor" } } })).toMatchObject({ ok: false });
		expect(parseRuleSet({ rules: [], groups: { packModes: [] } })).toMatchObject({ ok: false });
		// Absent: groups as before, with no packModes key.
		const none = parseRuleSet({ rules: [], groups: { packs: {} } });
		expect(none.ok && none.set.groups).toEqual({ packs: {}, crawlerVerify: null });
	});

	it("compiles the modes of packs that are on, for known packs only", () => {
		const set = { ...emptyRuleSet(), groups: { packs: { log4shell: true }, crawlerVerify: null, packModes: { log4shell: "monitor" as const, spring4shell: "monitor" as const, "no-such-pack": "monitor" as const } } };
		const { edge } = compileEdge(set, { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] });
		expect(edge.packModes).toEqual({ log4shell: "monitor", spring4shell: "monitor" });
		const applied = applyEdge(emptyEdgeWaf(), edge);
		expect(applied.rulePacks).toEqual(["log4shell"]);
		expect(applied.packModes).toEqual({ log4shell: "monitor" });
		expect(applyEdge(emptyEdgeWaf(), compileEdge(emptyRuleSet(), { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] }).edge)).not.toHaveProperty("packModes");
	});
});
