/**
 * @jest-environment node
 */

// SHIELD: one Policies page — the section of each setting, the one mode
// vocabulary, what blocks right now, the change summary, and where old
// Policies URLs now go.

import * as m from "@/constants/messages/en";
import { DEFAULT_ENFORCEMENT_SETTINGS, effectiveSettings } from "@/lib/platform/collector/enforcement-settings";
import { POLICY_LINKS } from "@/lib/platform/collector/policy-links";
import { blockingSettings, enforcementChanges, modeLabel, policyTabOfHash, sectionOfKey, sequenceChanges } from "@/lib/platform/collector/policy-overview";

describe("policy overview", () => {
	it("opens the tab an address hash names, or the tab holding a setting or sequence policy", () => {
		expect(policyTabOfHash("")).toBeNull();
		expect(policyTabOfHash("#coding-agents")).toBe("coding-agents");
		expect(policyTabOfHash("people-and-groups")).toBe("people-and-groups");
		expect(policyTabOfHash("#history")).toBe("history");
		expect(policyTabOfHash("#setting-guardFailClosed")).toBe("sensitive-data");
		expect(policyTabOfHash("#setting-approvedModelsMode")).toBe("ai-tools");
		expect(policyTabOfHash("#setting-injectionMode")).toBe("coding-agents");
		expect(policyTabOfHash("#sequence-exfil")).toBe("sequence-policies");
		expect(policyTabOfHash("#nothing-here")).toBeNull();
	});

	it("puts each setting in its section", () => {
		expect(sectionOfKey("sensitive.browser.payment_card")).toBe("sensitive-data");
		expect(sectionOfKey("guardFailClosed")).toBe("sensitive-data");
		expect(sectionOfKey("aiTools.deepseek")).toBe("ai-tools");
		expect(sectionOfKey("approvedModelsMode")).toBe("ai-tools");
		expect(sectionOfKey("injectionMode")).toBe("coding-agents");
	});

	it("speaks one mode vocabulary: an allowed tool is Off", () => {
		expect(["off", "allow", "warn", "mask", "block"].map(modeLabel)).toEqual(["Off", "Off", "Warn", "Mask", "Block"]);
	});

	it("says nothing blocks for the default policy", () => {
		expect(blockingSettings(effectiveSettings(DEFAULT_ENFORCEMENT_SETTINGS), [{ key: "p", name: "P", enabled: true, mode: "warn" }])).toEqual([]);
	});

	it("lists what blocks in every section, and ignores a policy that is switched off", () => {
		const effective = effectiveSettings({
			...DEFAULT_ENFORCEMENT_SETTINGS,
			"aiTools.default": "block",
			approvedModelsMode: "block",
			injectionMode: "block",
			editRules: [{ paths: ["infra/**"], action: "block", autoAcceptOnly: false, reason: "" }],
		});
		const items = blockingSettings(effective, [
			{ key: "a", name: "On and blocking", enabled: true, mode: "block" },
			{ key: "b", name: "Off but set to block", enabled: false, mode: "block" },
		]);
		expect(items.map((i) => i.section)).toEqual(["ai-tools", "ai-tools", "coding-agents", "coding-agents", "sequence-policies"]);
		expect(items.map((i) => i.anchor)).toEqual(["ai-tools", "setting-approvedModelsMode", "setting-editRules", "setting-injectionMode", "sequence-a"]);
		expect(items.at(-1)?.label).toBe(m.POLICIES_BLOCKS_ITEM(m.CENTRAL_POLICY_TAB_SEQUENCE, "On and blocking"));
	});

	it("summarizes each change in a line", () => {
		const saved = { ...DEFAULT_ENFORCEMENT_SETTINGS };
		const draft = { ...saved, injectionMode: "block", guardFailClosed: true };
		expect(enforcementChanges(saved, draft, "organisation")).toEqual([
			m.POLICIES_CHANGE(m.CENTRAL_POLICY_TAB_SENSITIVE, m.COLLECTOR_POLICY_GUARD_FAIL_CLOSED_LABEL, "On"),
			m.POLICIES_CHANGE(m.CENTRAL_POLICY_TAB_CODING, `${m.COLLECTOR_POLICY_INJECTION_TITLE} · ${m.COLLECTOR_POLICY_INJECTION_AGENTS_LABEL}`, "Block"),
		]);
		expect(enforcementChanges({ injectionMode: "off" }, {}, "environment")).toEqual([
			m.POLICIES_CHANGE(m.CENTRAL_POLICY_TAB_CODING, `${m.COLLECTOR_POLICY_INJECTION_TITLE} · ${m.COLLECTOR_POLICY_INJECTION_AGENTS_LABEL}`, m.POLICIES_CHANGE_INHERITED),
		]);
		expect(
			sequenceChanges(
				[{ key: "secret-then-egress", name: "Secret read, then data sent out", enabled: true, mode: "block" }],
				[{ key: "secret-then-egress", name: "Secret read, then data sent out", enabled: true, mode: "warn" }]
			)
		).toEqual(["Sequence: Secret read, then data sent out → Warn"]);
	});

	// SHIELD: security consolidation — old Policies URLs redirect on the server (security-consolidation-redirects.test.ts).
	it("links each part of the policy, and Violations to the violations source of Detections", () => {
		expect(POLICY_LINKS.aiTools).toBe("/compliance/policies#ai-tools");
		expect(POLICY_LINKS.violations).toBe("/detections/violations");
	});
});
