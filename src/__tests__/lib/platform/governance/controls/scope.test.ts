/**
 * @jest-environment node
 *
 * SHIELD: compliance per app and SDK-only monitoring — the controls engine is
 * not forked: each check result is labelled App or Organization-wide on an
 * app's report, and for an organisation with no enrolled computer a check only
 * a Collector could evidence is not applicable when it found nothing, while a
 * gap it did observe is kept.
 */
import { buildControlsExport, buildControlsReport } from "@/lib/platform/governance/controls/evaluate";
import { APP_SCOPED_SOURCES, COLLECTOR_ONLY_SOURCES, checkScope, collectorOnly, reportScope, scopeCheck } from "@/lib/platform/governance/controls/scope";
import { CONTROLS_REASON_SDK_ONLY } from "@/constants/messages/en";
import type { AppScope, CheckResult } from "@/lib/platform/governance/controls/types";
import { NOW, goodEvidence } from "../../../../../../test-support/controls-evidence";

jest.mock("@/lib/platform/governance/controls/sources", () => ({ readControlEvidence: jest.fn() }));

const APP: AppScope = { kind: "app", assetKey: "otel:abc123", serviceName: "checkout-api", name: "Checkout API" };

const result = (patch: Partial<CheckResult>): CheckResult => ({
	id: "oversight.coding_agents",
	title: "t",
	status: "no_evidence",
	reason: "r",
	counts: {},
	period: { start: NOW.toISOString(), end: NOW.toISOString() },
	sources: ["coding_agents", "enforcement"],
	evidence: [],
	...patch,
});

describe("which checks only a Collector could evidence", () => {
	it("counts settings out, and needs every data source to be Collector-only", () => {
		expect(COLLECTOR_ONLY_SOURCES).toEqual(["coding_agents", "devices", "ai_accounts"]);
		expect(collectorOnly(["coding_agents", "enforcement"])).toBe(true);
		expect(collectorOnly(["enforcement", "devices"])).toBe(true);
		expect(collectorOnly(["ai_accounts"])).toBe(true);
		expect(collectorOnly(["enforcement"])).toBe(false);
		expect(collectorOnly(["violations", "devices"])).toBe(false);
		expect(collectorOnly([])).toBe(false);
	});
});

describe("SDK-only monitoring", () => {
	it("answers a Collector-only check that found nothing as not applicable, with the reason", () => {
		const out = scopeCheck({ sdkOnly: true }, result({ status: "no_evidence" }));
		expect(out).toEqual(expect.objectContaining({ status: "not_applicable", reason: CONTROLS_REASON_SDK_ONLY }));
		expect(out.scope).toBeUndefined();
	});

	it("keeps a gap or a met it observed, and leaves other checks alone", () => {
		expect(scopeCheck({ sdkOnly: true }, result({ status: "gap" })).status).toBe("gap");
		expect(scopeCheck({ sdkOnly: true }, result({ status: "met" })).status).toBe("met");
		const other = result({ id: "evaluations.running", sources: ["evaluations"] });
		expect(scopeCheck({ sdkOnly: true }, other)).toEqual(other);
	});

	it("changes nothing for an organisation with computers", () => {
		const r = result({});
		expect(scopeCheck({ sdkOnly: false }, r)).toEqual(r);
		expect(scopeCheck({}, r)).toEqual(r);
	});

	it("makes the coding-agent oversight control not applicable rather than a gap in a report", () => {
		const before = buildControlsReport({ ...goodEvidence(), codingAgents: { sessions: 0, permissionsBypassed: 0, captureReduced: 0, subagentFanout: 0 } }, "30d", "iso_42001", []);
		const after = buildControlsReport({ ...goodEvidence(), sdkOnly: true, codingAgents: { sessions: 0, permissionsBypassed: 0, captureReduced: 0, subagentFanout: 0 } }, "30d", "iso_42001", []);
		const check = (r: typeof before) => r.framework.controls.flatMap((c) => c.checks).find((c) => c.id === "oversight.coding_agents");
		expect(check(before)?.status).toBe("no_evidence");
		expect(check(after)).toEqual(expect.objectContaining({ status: "not_applicable", reason: CONTROLS_REASON_SDK_ONLY }));
		expect(after.sdkOnly).toBe(true);
		expect(before.sdkOnly).toBeUndefined();
	});
});

describe("an app's report", () => {
	it("labels a check App only when every data source was narrowed to the app", () => {
		expect(checkScope("evaluations.running", ["evaluations"])).toBe("app");
		expect(checkScope("injection.detections", ["violations"])).toBe("app");
		expect(checkScope("impact.assessed", ["inventory", "impact_assessments"])).toBe("app");
		expect(checkScope("models.approved_list", ["approved_models", "enforcement"])).toBe("organization");
		expect(checkScope("audit.active", ["audit"])).toBe("organization");
		expect(checkScope("datasets.governed", ["datasets", "inventory"])).toBe("organization");
		expect(checkScope("soa.attestation", ["soa"])).toBe("organization");
	});

	it("labels the organisation's own parts of an app-scoped source Organization-wide", () => {
		for (const id of ["third_party.vendors", "third_party.key_hygiene"] as const) expect(checkScope(id, ["inventory"])).toBe("organization");
		for (const id of ["eu.literacy", "eu.incidents"] as const) expect(checkScope(id, ["eu_ai_act"])).toBe("organization");
		expect(checkScope("eu.classified", ["eu_ai_act", "inventory"])).toBe("app");
	});

	it("labels every check, and carries the scope with the sources split", () => {
		const report = buildControlsReport({ ...goodEvidence(), scope: APP }, "30d", "iso_42001", ["audit"]);
		const checks = report.framework.controls.flatMap((c) => c.checks);
		expect(checks.length).toBeGreaterThan(0);
		expect(checks.every((c) => c.scope === "app" || c.scope === "organization")).toBe(true);
		expect(checks.some((c) => c.scope === "app")).toBe(true);
		expect(report.scope).toEqual(expect.objectContaining({ kind: "app", assetKey: APP.assetKey, serviceName: "checkout-api" }));
		expect(report.scope!.appSources).toEqual(expect.arrayContaining([...APP_SCOPED_SOURCES]));
		expect(report.scope!.organizationWideSources).not.toContain("audit");
		expect(report.scope!.organizationWideSources).toContain("alerts");
	});

	it("leaves an environment's report and export as they were", () => {
		const report = buildControlsReport(goodEvidence(), "30d", "iso_42001", []);
		expect(report.scope).toBeUndefined();
		expect(report.framework.controls.flatMap((c) => c.checks).some((c) => "scope" in c)).toBe(false);
		const exported = buildControlsExport({ ...goodEvidence(), scope: APP }, "30d", null, [], "cfg_a");
		expect(exported.scope?.assetKey).toBe(APP.assetKey);
	});

	it("splits the sources it read", () => {
		const s = reportScope(APP, ["inventory", "audit", "evaluations", "alerts"]);
		expect(s.appSources).toEqual(["inventory", "evaluations"]);
		expect(s.organizationWideSources).toEqual(["audit", "alerts"]);
	});
});
