/**
 * @jest-environment node
 *
 * SHIELD: collector protection — a decoy touched always raises a critical
 * canary.triggered alert naming the agent and process; a collector rule
 * alerts when it blocked or its action is alert (and, when the rules cannot
 * be read, rather than staying quiet). Other decisions raise nothing here.
 */
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/collector/protection-store", () => ({ getProtection: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findUnique: jest.fn(async () => ({ projectId: "proj_a", project: { organisationId: "org_a" } })) } },
}));

import { emitAlertEvent } from "@/lib/alerts/emit";
import { getProtection } from "@/lib/platform/collector/protection-store";
import { canarySubject, notifyProtectionDecisions, ruleIdOfSubject } from "@/lib/platform/collector/protection-alerts";
import { alertKind } from "@/lib/alerts/kinds";

const decision = (attrs: Record<string, unknown>) => ({ name: "shield360.guard.decision", time: "2026-10-30T00:00:00Z", attrs });
const RULES = { rules: [{ id: "noisy", name: "Noisy", context: "agent_tool", expression: "true", action: "alert", enabled: true }, { id: "quiet", name: "Quiet", context: "agent_tool", expression: "true", action: "warn", enabled: true }], canary: { enabled: false, presets: [], envPaths: [] }, updatedAt: null };

beforeEach(() => {
	jest.clearAllMocks();
	(getProtection as jest.Mock).mockResolvedValue(RULES);
});

it("registers both alert kinds", () => {
	expect(alertKind("canary.triggered")).toMatchObject({ source: "event", defaultSeverity: "critical" });
	expect(alertKind("collector.rule")).toMatchObject({ source: "event", defaultSeverity: "warning" });
});

it("reads the subject's parts", () => {
	expect(canarySubject("canary:aws_credentials agent=claude-code process=claude")).toEqual({ location: "aws_credentials", agent: "claude-code", process: "claude" });
	expect(ruleIdOfSubject("rule:no-prod No prod")).toBe("no-prod");
	expect(ruleIdOfSubject("nope")).toBe("");
});

it("raises canary.triggered, critical, naming the agent and process", async () => {
	await notifyProtectionDecisions("cfg_a", "col_1", [
		decision({ "shield360.guard.name": "canary", "shield360.guard.subject": "canary:aws_credentials agent=claude-code process=claude", "shield360.guard.client": "claude-code", "shield360.guard.action": "warn", "shield360.session.id": "s1" }),
		decision({ "shield360.guard.name": "agent-guard", "shield360.guard.action": "block" }),
		{ name: "shield360.collector.usage", attrs: {} },
	]);
	expect(emitAlertEvent).toHaveBeenCalledTimes(1);
	const alert = (emitAlertEvent as jest.Mock).mock.calls[0][0];
	expect(alert).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", kind: "canary.triggered", severity: "critical", dedupeKey: "canary:cfg_a:col_1:s1" });
	expect(alert.title).toContain("claude-code");
	expect(alert.body).toContain("claude");
	expect(alert.attributes).toMatchObject({ agent: "claude-code", process: "claude", location: "aws_credentials" });
});

it("alerts on collector rules that blocked or are alert rules, and stays quiet for warn rules", async () => {
	await notifyProtectionDecisions("cfg_a", "col_1", [
		decision({ "shield360.guard.name": "collector-rule", "shield360.guard.subject": "rule:quiet", "shield360.guard.action": "block", "shield360.guard.client": "cursor" }),
		decision({ "shield360.guard.name": "collector-rule", "shield360.guard.subject": "rule:noisy", "shield360.guard.action": "warn" }),
		decision({ "shield360.guard.name": "collector-rule", "shield360.guard.subject": "rule:quiet", "shield360.guard.action": "warn" }),
	]);
	const calls = (emitAlertEvent as jest.Mock).mock.calls.map((c) => [c[0].kind, c[0].severity, c[0].attributes.rule]);
	expect(calls).toEqual([
		["collector.rule", "critical", "quiet"],
		["collector.rule", "warning", "noisy"],
	]);
	expect(getProtection).toHaveBeenCalledTimes(1);
});

it("alerts on every match when the rules cannot be read", async () => {
	(getProtection as jest.Mock).mockRejectedValue(new Error("db down"));
	await notifyProtectionDecisions("cfg_a", "col_1", [decision({ "shield360.guard.name": "collector-rule", "shield360.guard.subject": "rule:quiet", "shield360.guard.action": "warn" })]);
	expect(emitAlertEvent).toHaveBeenCalledTimes(1);
});

it("never throws", async () => {
	(emitAlertEvent as jest.Mock).mockRejectedValueOnce(new Error("boom"));
	await expect(notifyProtectionDecisions("cfg_a", "col_1", [decision({ "shield360.guard.name": "canary", "shield360.guard.subject": "canary:dotenv" })])).resolves.toBeUndefined();
});
