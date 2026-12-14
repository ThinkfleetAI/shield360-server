/**
 * @jest-environment node
 *
 * SHIELD: best-practice playbooks — the library is only what the product can
 * do: every template uses a trigger and steps the engine runs, narrows to
 * detection kinds that start playbooks and to response rule triggers that
 * exist, passes the playbook parse once its channel steps have a channel,
 * starts in dry run, and never contains without an approval step. Adding
 * one: the request parse refuses unknown keys and a changed trigger type.
 */

import getMessage from "@/constants/messages";
import { RESPONSE_TRIGGERS } from "@/lib/platform/response-rules/shared";
import { kindMatches } from "@/lib/security/playbooks/engine";
import { addedFrom, parseTemplateRequest, playbookTemplates, TEMPLATE_SPECS, templateNeeds, withChannels } from "@/lib/security/playbooks/library";
import {
	isDestructive,
	isStepType,
	isTriggerType,
	parsePlaybookInput,
	RESPONSE_TRIGGER_KEYS,
	TEMPLATE_CATEGORIES,
	TEMPLATE_NEEDS,
	unapprovedDestructive,
	type PlaybookReadiness,
} from "@/lib/security/playbooks/shared";
import { isSecurityKind } from "@/lib/security/risk/signals";

const m = getMessage();
const names = (key: string) => ({ name: m.PB_TEMPLATES[key]?.name ?? key, description: m.PB_TEMPLATES[key]?.description ?? "" });
const templates = playbookTemplates(names);

/** Kinds the product raises today that start playbooks (alerts' kind catalog); a pattern must match one. */
const RAISED_KINDS = Object.keys(m.ALERT_KIND_LABELS).filter(isSecurityKind);

describe("the library", () => {
	it("has 10 to 20 templates with unique keys, a version, a category and the messages to show them", () => {
		expect(templates.length).toBeGreaterThanOrEqual(10);
		expect(templates.length).toBeLessThanOrEqual(20);
		expect(new Set(templates.map((t) => t.key)).size).toBe(templates.length);
		for (const t of templates) {
			expect(t.key).toMatch(/^[a-z0-9_]{1,40}$/);
			expect(Number.isInteger(t.version) && t.version >= 1).toBe(true);
			expect(TEMPLATE_CATEGORIES).toContain(t.category);
			expect(t.needs.every((n) => (TEMPLATE_NEEDS as readonly string[]).includes(n))).toBe(true);
			expect(m.PB_TEMPLATES[t.key]?.name).toBeTruthy();
			expect(m.PB_TEMPLATES[t.key]?.description).toBeTruthy();
			expect(m.PB_TEMPLATE_WHY[t.key]).toBeTruthy();
			expect(t.input.templateKey).toBe(t.key);
		}
	});

	it("uses only triggers and steps the engine runs", () => {
		for (const t of templates) {
			expect(isTriggerType(t.input.trigger.type)).toBe(true);
			expect(t.input.steps.every((s) => isStepType(s.type))).toBe(true);
			for (const r of t.input.trigger.responseTriggers) {
				expect(RESPONSE_TRIGGER_KEYS).toContain(r);
				expect(RESPONSE_TRIGGERS).toContain(r);
			}
		}
	});

	it("narrows detections only to kinds that start playbooks and that the product raises", () => {
		expect(RAISED_KINDS.length).toBeGreaterThan(0);
		for (const t of templates) {
			for (const pattern of t.input.trigger.kinds) {
				const probe = pattern.endsWith(".*") ? `${pattern.slice(0, -2)}.x` : pattern;
				expect(isSecurityKind(probe)).toBe(true);
				expect(RAISED_KINDS.some((k) => kindMatches(pattern, k))).toBe(true);
			}
		}
	});

	it("passes the playbook parse once channels are chosen, in dry run, unchanged", () => {
		for (const t of templates) {
			const input = withChannels(t.input, "ch_1", "ch_2");
			const r = parsePlaybookInput(input);
			if (!r.ok) throw new Error(`${t.key}: ${r.field} ${r.step ?? ""}`);
			expect(r.value.dryRun).toBe(true);
			expect(r.value.steps).toEqual(input.steps.map((s) => (isDestructive(s.type) ? { ...s, auto: false } : s)));
			expect(r.value.trigger).toEqual(t.input.trigger);
		}
	});

	it("never contains without an approval step, and never marks a step automatic", () => {
		for (const t of templates) {
			expect(unapprovedDestructive(t.input.steps)).toBe(-1);
			expect(t.input.steps.some((s) => s.auto)).toBe(false);
		}
	});

	it("names Edge, the SDK, a channel or a response rule when its steps or trigger need one", () => {
		for (const t of templates) {
			const steps = t.input.steps.map((s) => s.type);
			if (steps.includes("contain_block") || steps.includes("contain_challenge")) expect(t.needs).toContain("edge");
			if (steps.includes("notify")) expect(t.needs).toContain("channel");
			if (steps.includes("ticket")) expect(t.needs).toContain("ticket_channel");
			if (t.input.trigger.type === "response_rule") expect(t.needs).toContain("response_rule");
			if (t.input.trigger.type === "ioc_match") expect(t.needs).toContain("threat_intel");
			if (t.input.trigger.kinds.some((k) => k.startsWith("rasp."))) expect(t.needs).toContain("sdk");
		}
	});

	it("each spec's version is what the template carries", () => {
		expect(templates.map((t) => [t.key, t.version])).toEqual(TEMPLATE_SPECS.map((s) => [s.key, s.version]));
	});
});

describe("withChannels", () => {
	it("fills notify and ticket steps, and keeps a channel already chosen", () => {
		const t = templates.find((x) => x.key === "escalate_critical")!;
		const out = withChannels(t.input, "ch_n", "ch_t");
		expect(out.steps.find((s) => s.type === "notify")?.channelId).toBe("ch_n");
		expect(out.steps.find((s) => s.type === "ticket")?.channelId).toBe("ch_t");
		expect(withChannels(out, "other", "other").steps.find((s) => s.type === "notify")?.channelId).toBe("ch_n");
		expect(withChannels(t.input, null, null).steps.find((s) => s.type === "notify")?.channelId).toBeUndefined();
	});
});

describe("templateNeeds", () => {
	const none: PlaybookReadiness = { edge: false, sdk: false, threatIntel: false, agents: false, decoys: false, collector: false, responseTriggers: [] };
	const t = templates.find((x) => x.key === "block_runtime_attacker")!;

	it("says what the environment lacks", () => {
		expect(templateNeeds(t, none, []).every((n) => !n.met)).toBe(true);
	});

	it("finds Edge, the SDK, a matching response rule and a channel that is on", () => {
		const ready = { ...none, edge: true, sdk: true, responseTriggers: ["rasp_attacks"] };
		const needs = templateNeeds(t, ready, [{ id: "c", name: "Ops", type: "slack", enabled: true }]);
		expect(needs.every((n) => n.met)).toBe(true);
		const off = templateNeeds(t, { ...ready, responseTriggers: ["auth_failures"] }, [{ id: "c", name: "Ops", type: "slack", enabled: false }]);
		expect(off.filter((n) => !n.met).map((n) => n.need).sort()).toEqual(["channel", "response_rule"]);
	});

	it("a ticket needs a webhook or PagerDuty channel", () => {
		const esc = templates.find((x) => x.key === "escalate_critical")!;
		expect(templateNeeds(esc, none, [{ id: "c", name: "Ops", type: "slack", enabled: true }]).find((n) => n.need === "ticket_channel")?.met).toBe(false);
		expect(templateNeeds(esc, none, [{ id: "c", name: "Hook", type: "webhook", enabled: true }]).find((n) => n.need === "ticket_channel")?.met).toBe(true);
	});
});

describe("parseTemplateRequest", () => {
	it("refuses a body that is not an object, and unknown or malformed keys", () => {
		expect(parseTemplateRequest(null, names)).toEqual({ ok: false, field: "body" });
		expect(parseTemplateRequest([], names)).toEqual({ ok: false, field: "body" });
		expect(parseTemplateRequest({}, names)).toEqual({ ok: false, field: "templateKey" });
		expect(parseTemplateRequest({ key: "nope_not_here" }, names)).toEqual({ ok: false, field: "templateKey" });
		expect(parseTemplateRequest({ key: "../x" }, names)).toEqual({ ok: false, field: "templateKey" });
		expect(parseTemplateRequest({ key: "constructor" }, names)).toEqual({ ok: false, field: "templateKey" });
	});

	it("adds a template as it is, in dry run, with the channels named", () => {
		const r = parseTemplateRequest({ key: "alert_prompt_injection", channelId: "ch_1" }, names);
		if (!r.ok) throw new Error(r.field);
		expect(r.input.dryRun).toBe(true);
		expect(r.input.templateKey).toBe("alert_prompt_injection");
		expect(r.input.steps[0].channelId).toBe("ch_1");
		expect(parseTemplateRequest({ key: "alert_prompt_injection" }, names)).toMatchObject({ ok: false, field: "channelId", step: 1 });
		expect(parseTemplateRequest({ key: "alert_prompt_injection", channelId: "bad id!" }, names)).toEqual({ ok: false, field: "channelId" });
	});

	it("takes the reviewed playbook, keeps the template's key, and refuses another trigger type", () => {
		const t = templates.find((x) => x.key === "block_known_attacker")!;
		const reviewed = { ...t.input, name: "Mine", dryRun: false, templateKey: "something_else" };
		const r = parseTemplateRequest({ key: t.key, playbook: reviewed }, names);
		if (!r.ok) throw new Error(r.field);
		expect(r.input).toMatchObject({ name: "Mine", dryRun: false, templateKey: t.key });
		expect(parseTemplateRequest({ key: t.key, playbook: { ...t.input, trigger: { type: "detection" } } }, names)).toEqual({ ok: false, field: "trigger" });
		expect(parseTemplateRequest({ key: t.key, playbook: "x" }, names)).toEqual({ ok: false, field: "body" });
		const unapproved = { ...t.input, steps: t.input.steps.filter((s) => s.type !== "approval") };
		expect(parseTemplateRequest({ key: t.key, playbook: unapproved }, names)).toMatchObject({ ok: false, field: "approval_required" });
	});
});

describe("addedFrom", () => {
	it("finds the environment's playbook from a template", () => {
		const items = [{ id: "a", templateKey: null }, { id: "b", templateKey: "escalate_critical" }];
		expect(addedFrom("escalate_critical", items)?.id).toBe("b");
		expect(addedFrom("alert_waf_spike", items)).toBeNull();
	});
});
