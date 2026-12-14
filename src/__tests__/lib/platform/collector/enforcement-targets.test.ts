// SHIELD: policy targeting — which settings a group or a person may set, the
// strictest of several policies, and how a person's groups and own target
// combine with the environment's policy.

import { AI_GUARD_KINDS } from "@/lib/platform/collector/ai-guard";
import {
	DEFAULT_ENFORCEMENT_SETTINGS,
	ENFORCEMENT_CHANNELS,
	type EnforcementSettings,
	effectiveSettings,
	enforcementView,
	sensitiveAction,
} from "@/lib/platform/collector/enforcement-settings";
import {
	isTargetableKey,
	parseTargetSettings,
	personSettings,
	storedTargetSettings,
	strictestSettings,
	targetPersonKey,
} from "@/lib/platform/collector/enforcement-targets";

const env = (extra: EnforcementSettings = {}) => effectiveSettings(DEFAULT_ENFORCEMENT_SETTINGS, extra);

describe("what a target may set", () => {
	it("allows per-person settings and refuses organization-only lists", () => {
		expect(isTargetableKey("sensitive.browser.email")).toBe(true);
		expect(isTargetableKey("aiTools.openai")).toBe(true);
		expect(isTargetableKey("aiWarnOverride")).toBe(true);
		expect(isTargetableKey("approvedModelsMode")).toBe(true);
		expect(isTargetableKey("customAiHosts")).toBe(false);
		expect(isTargetableKey("editRules")).toBe(false);
		expect(isTargetableKey("not.a.key")).toBe(false);
	});

	it("parses valid overrides and names the key it refuses", () => {
		expect(parseTargetSettings({ "aiTools.openai": "block" })).toEqual({ ok: true, settings: { "aiTools.openai": "block" } });
		expect(parseTargetSettings({ editRules: [] })).toEqual({ ok: false, error: "not_targetable", key: "editRules" });
		expect(parseTargetSettings({ "sensitive.coding_agents.default": "mask" })).toMatchObject({ ok: false, error: "coding_mask" });
		expect(parseTargetSettings("nope")).toMatchObject({ ok: false, error: "not_object" });
	});

	it("drops keys a target cannot hold when reading what is stored", () => {
		expect(storedTargetSettings(JSON.stringify({ "aiTools.openai": "warn", customAiHosts: [] }))).toEqual({ "aiTools.openai": "warn" });
		expect(storedTargetSettings("not json")).toEqual({});
	});

	it("keys a person by account name or e-mail, lower-cased, without a Windows domain", () => {
		expect(targetPersonKey("ACME\\JDoe")).toBe("jdoe");
		expect(targetPersonKey(" JDoe@Example.com ")).toBe("jdoe@example.com");
		expect(targetPersonKey("two words")).toBe("");
		expect(targetPersonKey("a,b")).toBe("");
		expect(targetPersonKey("x".repeat(300))).toBe("");
		expect(targetPersonKey(42)).toBe("");
	});
});

describe("the strictest of several policies", () => {
	it("returns one policy exactly as it is", () => {
		const one = env({ "aiTools.openai": "warn" });
		expect(strictestSettings([one])).toBe(one);
	});

	it("enforces at least what each policy does, for every channel and kind", () => {
		const a = env({ "sensitive.all.default": "warn", "sensitive.browser.email": "off" });
		const b = env({ "sensitive.browser.default": "block", "sensitive.proxy.api_key": "mask" });
		const out = strictestSettings([a, b]);
		for (const channel of ENFORCEMENT_CHANNELS) {
			for (const kind of AI_GUARD_KINDS) {
				const rank = { off: 0, warn: 1, mask: 2, block: 3 } as Record<string, number>;
				const worst = Math.max(rank[sensitiveAction(a, channel, kind)], rank[sensitiveAction(b, channel, kind)]);
				expect(rank[sensitiveAction(out, channel, kind)]).toBe(worst);
			}
		}
		expect(sensitiveAction(out, "browser", "email")).toBe("block");
	});

	it("blocks a tool either policy blocks, through its own value or the default", () => {
		const allowed = env({ "aiTools.openai": "allow", "aiTools.default": "allow" });
		const blockedByDefault = env({ "aiTools.default": "block" });
		const view = enforcementView(strictestSettings([allowed, blockedByDefault]));
		expect(view.aiTools.openai).toBe("block");
		expect(view.aiTools.default).toBe("block");
	});

	it("takes the stricter side of each boolean", () => {
		const out = strictestSettings([env({ aiWarnOverride: true, guardFailClosed: false }), env({ aiWarnOverride: false, guardFailClosed: true })]);
		expect(out.aiWarnOverride).toBe(false);
		expect(out.guardFailClosed).toBe(true);
	});

	it("never offers mask to coding agents", () => {
		// Coding agents inherit `all` here: their own default is unset.
		const out = strictestSettings([{ "sensitive.all.default": "mask" }, { "sensitive.all.default": "off" }]);
		expect(out["sensitive.coding_agents.default"]).toBe("block");
		expect(parseTargetSettings(Object.fromEntries(Object.entries(out).filter(([k]) => isTargetableKey(k)))).ok).toBe(true);
	});
});

describe("what applies to one person", () => {
	const environment = env({ "aiTools.anthropic": "block", "aiTools.openai": "allow" });
	const engineering = { "aiTools.anthropic": "allow" };
	const contractors = { "aiTools.anthropic": "block", "aiTools.openai": "warn" };

	it("is the environment's policy with no group and no own target", () => {
		expect(personSettings(environment, [], null)).toEqual(environment);
	});

	it("lets a group widen the environment's policy for its members", () => {
		expect(enforcementView(personSettings(environment, [engineering])).aiTools.anthropic).toBe("allow");
	});

	it("gives someone in two groups the stricter of them", () => {
		const view = enforcementView(personSettings(environment, [engineering, contractors]));
		expect(view.aiTools.anthropic).toBe("block");
		expect(view.aiTools.openai).toBe("warn");
	});

	it("lets the person's own target win over their groups", () => {
		const own = { "aiTools.anthropic": "allow", "aiTools.openai": "allow" };
		const view = enforcementView(personSettings(environment, [contractors], own));
		expect(view.aiTools.anthropic).toBe("allow");
		expect(view.aiTools.openai).toBe("allow");
	});
});
