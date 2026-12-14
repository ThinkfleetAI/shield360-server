/**
 * @jest-environment jsdom
 *
 * SHIELD: demo polish — values shown as labels, not keys: the Prompt injection
 * page lists each agent once, a key's hint fingerprint reads without its
 * token brackets, and alert kinds and span attributes have names.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));

import { clientBreakdown } from "@/components/(playground)/compliance/prompt-injection";
import * as en from "@/constants/messages/en";
import { displayKeyHint, keyDisplay } from "@/utils/key-hint";
import { alertKinds } from "@/lib/alerts/kinds";

describe("Prompt injection: agents and tools", () => {
	it("lists an agent seen through several origins once, with its counts added up", () => {
		const rows = clientBreakdown([
			{ client: "codex", origin: "coding_agent", events: 3, blocked: 1 },
			{ client: "claude-code", origin: "coding_agent", events: 3, blocked: 0 },
			{ client: "codex", origin: "api", events: 1, blocked: 0 },
			{ client: "codex", origin: "gateway", events: 2, blocked: 2 },
		]);
		expect(rows).toEqual([
			{ key: "codex", label: "Codex", events: 6, blocked: 3 },
			{ key: "claude-code", label: "Claude Code", events: 3, blocked: 0 },
		]);
	});

	it("names a gateway row with no client as the gateway", () => {
		expect(clientBreakdown([{ client: "", origin: "gateway", events: 2, blocked: 0 }])[0].label).toBe(en.INJECTION_ORIGIN_GATEWAY);
	});
});

describe("key hints", () => {
	it("shows the fingerprint without the token brackets, and nothing else changes", () => {
		expect(displayKeyHint("[key_hint:fp_6a6a819e] (ANTHROPIC_API_KEY)")).toBe("fp_6a6a819e (ANTHROPIC_API_KEY)");
		expect(displayKeyHint("key_demo_6 · [key_hint:fp_7c2a5331]")).toBe("key_demo_6 · fp_7c2a5331");
		expect(displayKeyHint("[key_hint:]")).toBe("—");
		expect(displayKeyHint("no token here")).toBe("no token here");
	});

	it("reads a vendor key as its name and a short fingerprint, never a raw id", () => {
		const named = keyDisplay({ name: "contract reviewer", keyId: "key_demo_6", token: "[key_hint:fp_6a6a819e]", product: "Anthropic API" });
		expect(named.primary).toBe("contract reviewer");
		expect(named.secondary).toBe("Fingerprint 6a6a819e");
		expect(named.secondary).not.toMatch(/fp_|key_demo/);
		expect(named.title).toContain("key_demo_6");
		const unnamed = keyDisplay({ name: "  ", keyId: "key_abc", token: "[key_hint]", product: "OpenAI API" });
		expect(unnamed.primary).toBe("Unnamed OpenAI API key");
		expect(unnamed.primary).not.toContain("key_abc");
		expect(unnamed.secondary).toBe(en.API_KEY_FINGERPRINT_PENDING);
		expect(keyDisplay({ token: "[key_hint:fp_88fad672]" }).primary).toBe("Unnamed key");
	});
});

describe("labels", () => {
	it("names every alert kind the product raises", () => {
		for (const { kind } of alertKinds()) expect(en.ALERT_KIND_LABELS).toHaveProperty([kind]);
	});

	it("reads the risk and alert count on the Computers list in words", () => {
		expect(en.ROSTER_RISK_LABELS.high).toBe("High risk");
		expect(en.ROSTER_OPEN_ALERTS(1)).toBe("1 alert");
		expect(en.ROSTER_OPEN_ALERTS(3)).toBe("3 alerts");
	});

	it("says 1 year and 1 record, not 1 years and 1 records", () => {
		expect(en.COMPLIANCE_OVERVIEW_RETENTION_YEARS(1)).toBe("1 year");
		expect(en.COMPLIANCE_OVERVIEW_RETENTION_YEARS(2)).toBe("2 years");
		expect(en.COMPLIANCE_OVERVIEW_AUDIT_SUMMARY(1, 1, 1, 0)).toBe("1 record: 1 change, 1 read of sensitive data.");
		expect(en.EVIDENCE_REPORT_FINDINGS_SUMMARY(1, 0, 1, 0, 1)).toContain("1 accepted as a risk.");
	});
});
