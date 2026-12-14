/**
 * @jest-environment node
 *
 * SHIELD: automation workflows — parsing a workflow from a body, and whether
 * an event matches its trigger and conditions, and the key that makes one run
 * per workflow and event.
 */
import { conditionsMatch, eventKeyOf, isSecurityKind, triggerMatches, type TriggerEvent } from "@/lib/automation/match";
import { parseWorkflowInput, readSteps, type WorkflowConditions } from "@/lib/automation/shared";
import getMessage from "@/constants/messages";

const m = getMessage();

const alertEvent = (over: Partial<TriggerEvent["subject"]> = {}, attributes: Record<string, unknown> = {}, event: TriggerEvent["event"] = "opened"): TriggerEvent => ({
	organisationId: "org_a",
	projectId: "proj_a",
	databaseConfigId: "cfg_a",
	event,
	subject: { type: "alert", id: "evt_1", kind: "uptime.down", title: "Checkout is down", severity: "critical", service: "checkout", link: "/alerts", ...over },
	attributes,
});

const problemEvent = (event: TriggerEvent["event"] = "opened"): TriggerEvent => ({
	...alertEvent({}, {}, event),
	subject: { type: "problem", id: "prob_1", kind: "problem", title: "checkout degraded", severity: "warning", service: "checkout", link: "/telemetry/problems/prob_1" },
});

const anyConditions: WorkflowConditions = { minSeverity: "info", services: [], environments: [], labels: [] };

const body = (over: Record<string, unknown> = {}) => ({
	name: "Page on checkout problems",
	trigger: { type: "problem", events: ["opened"] },
	steps: [{ type: "notify", channelId: "chn_1" }],
	...over,
});

describe("parseWorkflowInput", () => {
	it("takes a minimal workflow and starts it in dry run with the default caps", () => {
		const [err, input] = parseWorkflowInput(body());
		expect(err).toBeNull();
		expect(input).toMatchObject({ enabled: true, dryRun: true, maxRunsPerHour: 10, remediationsPerHour: 3, conditions: anyConditions, trigger: { type: "problem", events: ["opened"], kinds: [] } });
	});

	it("reads kinds, services, environments and labels from strings", () => {
		const [err, input] = parseWorkflowInput(
			body({
				trigger: { type: "alert", events: ["opened", "escalated"], kinds: "uptime.down, ai_security.*" },
				conditions: { minSeverity: "warning", services: "checkout, cart", environments: "production", labels: "team=payments\nregion=eu" },
			})
		);
		expect(err).toBeNull();
		expect(input!.trigger.kinds).toEqual(["uptime.down", "ai_security.*"]);
		expect(input!.conditions).toEqual({
			minSeverity: "warning",
			services: ["checkout", "cart"],
			environments: ["production"],
			labels: [
				{ key: "team", value: "payments" },
				{ key: "region", value: "eu" },
			],
		});
	});

	it.each([
		["not an object", "nope", m.MALFORMED_INPUTS],
		["no name", body({ name: "" }), m.AUTOMATION_INVALID_NAME(120)],
		["unknown trigger", body({ trigger: { type: "cron", events: ["opened"] } }), m.AUTOMATION_INVALID_TRIGGER],
		["no events", body({ trigger: { type: "problem", events: [] } }), m.AUTOMATION_INVALID_EVENTS],
		["bad kind", body({ trigger: { type: "alert", events: ["opened"], kinds: ["Not A Kind"] } }), m.AUTOMATION_INVALID_KINDS(20)],
		["bad severity", body({ conditions: { minSeverity: "fatal" } }), m.AUTOMATION_INVALID_SEVERITY],
		["bad label", body({ conditions: { labels: "no equals sign" } }), m.AUTOMATION_INVALID_LABELS(10)],
		["no steps", body({ steps: [] }), m.AUTOMATION_INVALID_STEPS(10)],
		["unknown step", body({ steps: [{ type: "shell" }] }), m.AUTOMATION_INVALID_STEP_TYPE(1)],
		["channel step without a channel", body({ steps: [{ type: "webhook" }] }), m.AUTOMATION_INVALID_STEP_CHANNEL(1)],
		["channel id that is not an id", body({ steps: [{ type: "notify", channelId: "../x" }] }), m.AUTOMATION_INVALID_STEP_CHANNEL(1)],
		["runs cap out of range", body({ maxRunsPerHour: 1000 }), m.AUTOMATION_INVALID_LIMIT(m.AUTOMATION_FIELD_MAX_RUNS, 1, 100)],
		["remediation cap not whole", body({ remediationsPerHour: 1.5 }), m.AUTOMATION_INVALID_LIMIT(m.AUTOMATION_FIELD_REMEDIATIONS, 1, 20)],
	])("refuses %s", (_label, raw, message) => {
		expect(parseWorkflowInput(raw)).toEqual([message, null]);
	});

	it("keeps auto and dry run only on remediations, and never a field it does not know", () => {
		const [, input] = parseWorkflowInput(
			body({
				steps: [
					{ type: "notify", channelId: "chn_1", auto: true, url: "https://evil.example" },
					{ type: "contain_agent", auto: true, dryRun: true, secret: "x" },
				],
			})
		);
		expect(input!.steps).toEqual([
			{ type: "notify", channelId: "chn_1" },
			{ type: "contain_agent", auto: true, dryRun: true },
		]);
		expect(readSteps([{ type: "edge_block", auto: "yes" }, { type: "bogus" }])).toEqual([{ type: "edge_block", auto: false, dryRun: false }]);
	});
});

describe("triggerMatches", () => {
	it("matches events the trigger lists", () => {
		expect(triggerMatches({ type: "problem", events: ["opened"], kinds: [] }, problemEvent())).toBe(true);
		expect(triggerMatches({ type: "problem", events: ["resolved"], kinds: [] }, problemEvent())).toBe(false);
		expect(triggerMatches({ type: "problem", events: ["opened"], kinds: [] }, alertEvent())).toBe(false);
	});

	it("matches alert kinds exactly or by prefix, and any kind when none is given", () => {
		const t = (kinds: string[]) => ({ type: "alert" as const, events: ["opened" as const], kinds });
		expect(triggerMatches(t([]), alertEvent())).toBe(true);
		expect(triggerMatches(t(["uptime.down"]), alertEvent())).toBe(true);
		expect(triggerMatches(t(["uptime.*"]), alertEvent())).toBe(true);
		expect(triggerMatches(t(["uptime.tls_expiring"]), alertEvent())).toBe(false);
		expect(triggerMatches(t(["up.*"]), alertEvent())).toBe(false);
		expect(triggerMatches(t([]), problemEvent())).toBe(false);
	});

	it("knows an SLO burn and a security event", () => {
		expect(triggerMatches({ type: "slo_burn", events: ["opened"], kinds: [] }, alertEvent({ kind: "slo.burn_rate" }))).toBe(true);
		expect(triggerMatches({ type: "slo_burn", events: ["opened"], kinds: [] }, alertEvent())).toBe(false);
		expect(triggerMatches({ type: "security", events: ["opened"], kinds: [] }, alertEvent({ kind: "rasp.attack" }))).toBe(true);
		expect(triggerMatches({ type: "security", events: ["opened"], kinds: [] }, alertEvent())).toBe(false);
	});

	it("never counts the kill switch's own alert as a security event", () => {
		expect(isSecurityKind("agent_authorization.kill_switch")).toBe(false);
		expect(isSecurityKind("ai_security.jailbreak")).toBe(true);
		expect(isSecurityKind("collector.tamper")).toBe(true);
		expect(isSecurityKind("collector.silent")).toBe(false);
	});
});

describe("conditionsMatch", () => {
	it("checks severity, services and labels", () => {
		expect(conditionsMatch({ ...anyConditions, minSeverity: "critical" }, alertEvent({ severity: "warning" }))).toBe(false);
		expect(conditionsMatch({ ...anyConditions, minSeverity: "warning" }, alertEvent())).toBe(true);
		expect(conditionsMatch({ ...anyConditions, services: ["Checkout"] }, alertEvent())).toBe(true);
		expect(conditionsMatch({ ...anyConditions, services: ["cart"] }, alertEvent())).toBe(false);
		expect(conditionsMatch({ ...anyConditions, labels: [{ key: "team", value: "payments" }] }, alertEvent({}, { team: "payments" }))).toBe(true);
		expect(conditionsMatch({ ...anyConditions, labels: [{ key: "team", value: "payments" }] }, alertEvent({}, { team: "search" }))).toBe(false);
	});

	it("does not run a narrowed workflow for an event that cannot answer the condition", () => {
		const prod = { ...anyConditions, environments: ["production"] };
		expect(conditionsMatch(prod, alertEvent({}, { environment: "production" }))).toBe(true);
		expect(conditionsMatch(prod, alertEvent({}, { "deployment.environment": "staging" }))).toBe(false);
		expect(conditionsMatch(prod, alertEvent())).toBe(false);
		expect(conditionsMatch({ ...anyConditions, labels: [{ key: "team", value: "x" }] }, problemEvent())).toBe(false);
		expect(conditionsMatch({ ...anyConditions, services: ["checkout"] }, alertEvent({ service: "" }))).toBe(false);
	});
});

describe("eventKeyOf", () => {
	it("is the same for a retried event and new for a new severity", () => {
		expect(eventKeyOf(alertEvent())).toBe("alert:evt_1:opened");
		expect(eventKeyOf(alertEvent())).toBe(eventKeyOf(alertEvent()));
		expect(eventKeyOf(alertEvent({ severity: "warning" }, {}, "escalated"))).toBe("alert:evt_1:escalated:warning");
		expect(eventKeyOf(alertEvent({ severity: "critical" }, {}, "escalated"))).toBe("alert:evt_1:escalated:critical");
		expect(eventKeyOf(problemEvent("resolved"))).toBe("problem:prob_1:resolved");
	});
});
