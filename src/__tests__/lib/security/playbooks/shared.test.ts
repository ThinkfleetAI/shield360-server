/**
 * @jest-environment node
 *
 * SHIELD: SOAR playbooks — parsing a playbook from a request: shapes and
 * limits, conditions, and the rule that every destructive step is approved
 * (an approval step before it, or marked automatic). The templates parse once
 * their channel steps have a channel.
 */

import getMessage from "@/constants/messages";
import { playbookTemplates } from "@/lib/security/playbooks/library";
import { parseCondition, parsePlaybookInput, readSteps, unapprovedDestructive } from "@/lib/security/playbooks/shared";

const body = (over: Record<string, unknown> = {}) => ({
	name: "Escalate",
	trigger: { type: "detection", minSeverity: "critical" },
	steps: [{ type: "notify", channelId: "ch_1" }],
	...over,
});

describe("parsePlaybookInput", () => {
	it("accepts a playbook and starts it in dry run", () => {
		const r = parsePlaybookInput(body());
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.value.dryRun).toBe(true);
			expect(r.value.steps[0]).toEqual({ id: "s1", type: "notify", channelId: "ch_1" });
			expect(r.value.maxRunsPerHour).toBe(20);
		}
	});

	it.each([
		[{ name: "" }, "name"],
		[{ trigger: { type: "nope" } }, "trigger"],
		[{ trigger: { type: "detection", minSeverity: "loud" } }, "minSeverity"],
		[{ trigger: { type: "detection", kinds: ["Bad Kind"] } }, "kinds"],
		[{ trigger: { type: "response_rule", responseTriggers: ["teleport"] } }, "responseTriggers"],
		[{ trigger: { type: "risk_threshold", threshold: 0 } }, "threshold"],
		[{ steps: [] }, "steps"],
		[{ steps: Array.from({ length: 16 }, () => ({ type: "enrich_intel" })) }, "steps"],
		[{ maxRunsPerHour: 0 }, "maxRunsPerHour"],
		[{ enabled: "yes" }, "enabled"],
	])("refuses %j (%s)", (over, field) => {
		const r = parsePlaybookInput(body(over));
		expect(r).toMatchObject({ ok: false, field });
	});

	it("names the step that is wrong", () => {
		expect(parsePlaybookInput(body({ steps: [{ type: "enrich_geo" }, { type: "notify" }] }))).toMatchObject({ ok: false, field: "channelId", step: 2 });
		expect(parsePlaybookInput(body({ steps: [{ type: "stop" }] }))).toMatchObject({ ok: false, field: "condition", step: 1 });
		expect(parsePlaybookInput(body({ steps: [{ type: "contain_block", ttlMinutes: 0 }] }))).toMatchObject({ ok: false, field: "ttlMinutes", step: 1 });
		expect(parsePlaybookInput(body({ steps: [{ id: "a", type: "case" }, { id: "a", type: "case" }] }))).toMatchObject({ ok: false, field: "id", step: 2 });
	});

	it("refuses a destructive step without an approval step before it", () => {
		expect(parsePlaybookInput(body({ steps: [{ type: "contain_block" }, { type: "approval" }] }))).toMatchObject({ ok: false, field: "approval_required", step: 1 });
		expect(parsePlaybookInput(body({ steps: [{ type: "approval" }, { type: "contain_block" }, { type: "revoke_agent_key" }] })).ok).toBe(true);
		// Marked automatic: the store checks the organisation allows it.
		expect(parsePlaybookInput(body({ steps: [{ type: "contain_agent", auto: true }] })).ok).toBe(true);
		expect(unapprovedDestructive([{ id: "a", type: "contain_challenge" }])).toBe(0);
	});

	it("reads conditions strictly", () => {
		expect(parseCondition({ field: "country", op: "in", value: "us, de" })).toEqual({ field: "country", op: "in", value: ["US", "DE"] });
		expect(parseCondition({ field: "country", op: "gte", value: ["US"] })).toBeNull();
		expect(parseCondition({ field: "risk_score", op: "gte", value: 101 })).toBeNull();
		expect(parseCondition({ field: "intel_matched", op: "eq", value: "true" })).toBeNull();
		expect(parseCondition({ field: "asn", op: "not_in", value: [13335] })).toEqual({ field: "asn", op: "not_in", value: ["13335"] });
		expect(parseCondition(undefined)).toBeUndefined();
	});

	it("drops what a stored row should not have", () => {
		expect(readSteps([{ type: "notify", channelId: "c" }, { type: "teleport" }, "x"])).toEqual([{ id: "s1", type: "notify", channelId: "c" }]);
	});
});

describe("templates", () => {
	const m = getMessage();
	const templates = playbookTemplates((key) => m.PB_TEMPLATES[key]);

	it("include the first three starting points, each in dry run (the library's own tests cover the rest)", () => {
		expect(templates.map((t) => t.key)).toEqual(expect.arrayContaining(["block_bruteforce", "escalate_critical", "enrich_investigate_high"]));
		expect(templates.every((t) => t.input.dryRun && t.input.name)).toBe(true);
	});

	it("parse once a channel is chosen, and the block waits for approval", () => {
		for (const t of templates) {
			const steps = t.input.steps.map((s) => (s.type === "notify" || s.type === "ticket" ? { ...s, channelId: "ch_1" } : s));
			const r = parsePlaybookInput({ ...t.input, steps });
			expect(r.ok).toBe(true);
		}
		const block = templates[0].input.steps;
		expect(block.findIndex((s) => s.type === "approval")).toBeLessThan(block.findIndex((s) => s.type === "contain_block"));
		expect(block.find((s) => s.type === "contain_block")?.ttlMinutes).toBe(60);
	});
});
