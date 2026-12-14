import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { getEdgeRulePacks } from "@/lib/security/patch-feed/effective";
import { emptyEdgeWaf, isAddressOrCidr, parseEdgeWaf, readStoredEdgeWaf } from "@/lib/platform/edge/waf-settings";

// SHIELD: Edge WAF settings from the console (lib/platform/edge/waf-settings.ts).

describe("Edge WAF settings", () => {
	it("sends nothing while nothing is set, so instances run on their own file", () => {
		expect(edgeWafPolicy(emptyEdgeWaf())).toBeUndefined();
		expect(readStoredEdgeWaf(null)).toEqual(emptyEdgeWaf());
		expect(readStoredEdgeWaf({ defaults: { mode: "nonsense" } })).toEqual(emptyEdgeWaf());
	});

	it("renders defaults as the * route, expands rule packs and versions by content", () => {
		const s = parseEdgeWaf({
			defaults: { enabled: true, mode: "block", paranoiaLevel: null },
			routes: { web: { inboundThreshold: 10 }, idle: {} },
			exclusions: [{ route: "*", rules: [942100], note: "kept in the console only" }],
			rulePacks: ["spring4shell"],
		})!;
		const p = edgeWafPolicy(s)!;
		expect(p.routes).toEqual({ "*": { enabled: true, mode: "block" }, web: { inboundThreshold: 10 } });
		expect(p.exclusions).toEqual([{ route: "*", rules: [942100] }]);
		expect(p.rulePacks).toEqual([{ id: "spring4shell", rules: getEdgeRulePacks().find((x) => x.id === "spring4shell")!.rules }]);
		expect(p.version).toMatch(/^[0-9a-f]{16}$/);
		expect(edgeWafPolicy(s)!.version).toBe(p.version);
		expect(edgeWafPolicy({ ...s, rulePacks: [] })!.version).not.toBe(p.version);
	});

	it("keeps every pack inside Edge's limits", () => {
		expect(getEdgeRulePacks().length).toBeGreaterThan(0);
		for (const pack of getEdgeRulePacks()) {
			expect(pack.id).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/);
			for (const rule of pack.rules) {
				expect(rule).toMatch(/^Sec(Rule|Action) /);
				expect(rule).not.toMatch(/[\r\n]/);
				expect(rule.toLowerCase()).not.toMatch(/ctl:|ruleengine|exec:/);
				const id = Number(/id:(\d+)/.exec(rule)?.[1]);
				expect(id).toBeGreaterThanOrEqual(88_000_000);
				expect(id).toBeLessThanOrEqual(88_999_999);
			}
		}
	});

	it("reads addresses and CIDRs", () => {
		for (const ok of ["10.0.0.1", "10.0.0.0/8", "2001:db8::1", "2001:db8::/32", "0.0.0.0/0", "::", "::1", "::ffff:192.0.2.1", "2001:db8:0:0:0:0:0:1"])
			expect([ok, isAddressOrCidr(ok)]).toEqual([ok, true]);
		for (const bad of ["10.0.0.0/33", "2001:db8::/129", "10.0.0.0/8/1", "host", "10.0.0.1/", "10.0.0/8", "256.1.1.1", "01.1.1.1", "1:2:3:4:5:6:7:8:9", "1::2::3", "2001:db8::g"])
			expect([bad, isAddressOrCidr(bad)]).toEqual([bad, false]);
	});
});
