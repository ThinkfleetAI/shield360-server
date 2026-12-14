/**
 * @jest-environment node
 *
 * SHIELD: enforcing the approved model list. The central policy holds the
 * mode (off, warn, block), the environment holds the list; the AI proxy is
 * handed both, its decisions reach the Violations feed as their own
 * category, and a warned or blocked request raises models.unapproved_use
 * without naming the person, the machine or the prompt.
 */

const findConfig = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: (...args: unknown[]) => findConfig(...args) } } }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(async () => ({ err: null })) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/collector/policy", () => ({
	...jest.requireActual("@/lib/platform/collector/policy"),
	getCollectorPolicy: jest.fn(),
	getGuardFingerprintKey: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/governance/approved-models-policy", () => ({
	...jest.requireActual("@/lib/platform/governance/approved-models-policy"),
	getApprovedModelsPolicy: jest.fn(),
}));

import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertKind } from "@/lib/alerts/kinds";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import {
	DEFAULT_ENFORCEMENT_SETTINGS,
	effectiveSettings,
	enforcementFingerprint,
	enforcementView,
	parseEnforcementSettings,
	storedEnforcementSettings,
} from "@/lib/platform/collector/enforcement-settings";
import { hostedProxyPolicy, sanitizeHostedEvents } from "@/lib/platform/collector/hosted-proxy";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { approvedModelsEnforcement, getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import { SOURCES } from "@/lib/platform/compliance/violations-feed";
import { isUnapprovedModelDecision, notifyUnapprovedModels } from "@/lib/security/guard/model-alerts";

const emit = emitAlertEvent as jest.Mock;
const LIST = { enabled: true, providers: ["openai", "anthropic"], models: ["gpt-4o", "claude-*"] };

beforeEach(() => {
	jest.clearAllMocks();
	findConfig.mockResolvedValue({ projectId: "proj_1", project: { organisationId: "org_1" } });
});

describe("the mode in the central policy", () => {
	it("is off unless an organization turns it on", () => {
		expect(DEFAULT_ENFORCEMENT_SETTINGS.approvedModelsMode).toBe("off");
		expect(enforcementView(effectiveSettings(null)).approvedModelsMode).toBe("off");
		// An organisation policy saved before the setting existed reads as off.
		const { approvedModelsMode: _, ...older } = DEFAULT_ENFORCEMENT_SETTINGS;
		expect(enforcementView(effectiveSettings(older)).approvedModelsMode).toBe("off");
	});

	it("accepts off, warn and block, and an environment may override it", () => {
		const org = { ...DEFAULT_ENFORCEMENT_SETTINGS, approvedModelsMode: "warn" };
		expect(parseEnforcementSettings(org, { complete: true })).toEqual({ ok: true, settings: org });
		expect(enforcementView(effectiveSettings(org, { approvedModelsMode: "block" })).approvedModelsMode).toBe("block");
		expect(parseEnforcementSettings({ approvedModelsMode: "mask" }, { complete: false })).toEqual({ ok: false, error: "invalid_value", key: "approvedModelsMode" });
	});

	it("reads a damaged stored value as block, and counts in what an environment enforces", () => {
		expect(storedEnforcementSettings(JSON.stringify({ approvedModelsMode: "sometimes" })).approvedModelsMode).toBe("block");
		const off = effectiveSettings(DEFAULT_ENFORCEMENT_SETTINGS);
		expect(enforcementFingerprint(off)).not.toBe(enforcementFingerprint({ ...off, approvedModelsMode: "warn" }));
	});
});

describe("what an enforcement point is handed", () => {
	it("is the list and the mode, only when both are on", () => {
		expect(approvedModelsEnforcement(LIST, "block")).toEqual({ mode: "block", providers: ["anthropic", "openai"], models: ["claude-*", "gpt-4o"] });
		expect(approvedModelsEnforcement(LIST, "off")).toBeUndefined();
		expect(approvedModelsEnforcement(LIST, undefined)).toBeUndefined();
		expect(approvedModelsEnforcement({ ...LIST, enabled: false }, "block")).toBeUndefined();
		expect(approvedModelsEnforcement({ ...LIST, providers: [] }, "warn")).toBeUndefined();
	});

	it("reaches the hosted proxy for its own environment, and changes the policy's version", async () => {
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ aiGuard: "off", aiTools: {}, approvedModelsMode: "warn" });
		(getApprovedModelsPolicy as jest.Mock).mockResolvedValue(LIST);
		const on = await hostedProxyPolicy("cfg_a");
		expect(getApprovedModelsPolicy).toHaveBeenCalledWith("cfg_a");
		expect(on.approvedModels).toEqual({ mode: "warn", providers: ["anthropic", "openai"], models: ["claude-*", "gpt-4o"] });

		(getCollectorPolicy as jest.Mock).mockResolvedValue({ aiGuard: "off", aiTools: {}, approvedModelsMode: "off" });
		const off = await hostedProxyPolicy("cfg_a");
		expect(off.approvedModels).toBeUndefined();
		expect(off.version).not.toBe(on.version);
	});

	it("leaves the list out of the hosted policy when it cannot be read", async () => {
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ aiGuard: "block", aiTools: {}, approvedModelsMode: "block" });
		(getApprovedModelsPolicy as jest.Mock).mockRejectedValue(new Error("db down"));
		const policy = await hostedProxyPolicy("cfg_a");
		expect(policy.aiGuard).toBe("block");
		expect(policy.approvedModels).toBeUndefined();
	});

	it("keeps the hosted proxy's approved-models decisions, and nothing it may not set", () => {
		const [event] = sanitizeHostedEvents([
			{
				name: COLLECTOR_EVENTS.guardDecision,
				attrs: {
					"shield360.guard.name": "approved-models",
					"shield360.guard.action": "blocked",
					"gen_ai.request.model": "gpt-4.1",
					"host.name": "attacker-chosen",
				},
			},
		]);
		expect(event.attrs).toEqual(expect.objectContaining({ "shield360.guard.name": "approved-models", "gen_ai.request.model": "gpt-4.1", "host.name": "hosted-proxy" }));
	});
});

describe("the Violations feed", () => {
	it("files the proxy's decisions under unapproved models, as warnings, summarized by the model", () => {
		const guard = SOURCES.find((s) => s.key === "guard")!;
		expect(guard.categories).toContain("unapproved_model");
		expect(guard.categorySql).toMatch(/^multiIf\(.*\(guard_name = 'approved-models'\), 'unapproved_model'/);
		expect(guard.severitySql).toMatch(/^multiIf\(.*\(guard_name = 'approved-models'\), 'warning'/);
		const row = guard.toRow({ event_id: "e1", u_category: "unapproved_model", u_outcome: "blocked", u_severity: "warning", model: "gpt-4.1", findings: "", subject: "" });
		expect(row).toEqual(expect.objectContaining({ category: "unapproved_model", outcome: "blocked", summary: "gpt-4.1" }));
	});
});

describe("models.unapproved_use", () => {
	const row = (patch: Record<string, string> = {}) => ({
		event_id: "evt_1",
		guard_name: "approved-models",
		action: "warn",
		model: "gpt-4.1",
		client: "openai-api",
		source: "proxy",
		user_name: "ana",
		host_name: "ana-mac",
		...patch,
	});

	it("is registered as an event kind", () => {
		expect(alertKind("models.unapproved_use")).toEqual(expect.objectContaining({ source: "event", defaultSeverity: "warning" }));
	});

	it("is raised only for approved-models decisions that warned or blocked", () => {
		expect(isUnapprovedModelDecision(row())).toBe(true);
		expect(isUnapprovedModelDecision(row({ action: "block" }))).toBe(true);
		expect(isUnapprovedModelDecision(row({ action: "allow" }))).toBe(false);
		expect(isUnapprovedModelDecision(row({ guard_name: "ai-tools" }))).toBe(false);
	});

	it("groups one model and outcome into one alert, with counts and never the person or machine", async () => {
		await notifyUnapprovedModels("cfg_1", [row(), row({ event_id: "evt_2" }), row({ action: "block" }), row({ guard_name: "prompt-protection" })]);
		expect(emit).toHaveBeenCalledTimes(2);
		const warned = emit.mock.calls.map((c) => c[0]).find((a) => a.dedupeKey.endsWith(":warned"));
		expect(warned).toEqual(
			expect.objectContaining({
				kind: "models.unapproved_use",
				severity: "warning",
				projectId: "proj_1",
				dedupeKey: "models.unapproved_use:proj_1:gpt-4.1:warned",
				link: "/compliance/policies?tab=violations&category=unapproved_model&violation=guard:evt_1",
			})
		);
		expect(warned.attributes.count).toBe(2);
		for (const [alert] of emit.mock.calls) expect(JSON.stringify(alert)).not.toMatch(/ana/);
	});

	it("never throws into ingest", async () => {
		findConfig.mockRejectedValue(new Error("database is down"));
		await expect(notifyUnapprovedModels("cfg_1", [row()])).resolves.toBeUndefined();
	});
});
