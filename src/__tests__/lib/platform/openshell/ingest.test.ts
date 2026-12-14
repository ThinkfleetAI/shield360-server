/**
 * @jest-environment node
 *
 * SHIELD: NVIDIA OpenShell — sandbox decisions through the platform.
 *
 * fixtures/openshell-traces.json is what the collector's encoder
 * (cli/internal/collector/openshell) made of a real OpenShell v0.1.5
 * sandbox's logs (cli/internal/collector/openshell/testdata), paths kept: the
 * request a machine at content capture "full" sends. These tests take it
 * through what the platform does with it: the attribute contract with the Go
 * side, a person's narrowing, the write path, activity provenance, alerts and
 * span rules.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));
jest.mock("@/lib/platform/otlp/enrich", () => ({ enrichTables: jest.fn(async () => ({ mapped: 0, redacted: 0, priced: 0 })) }));
jest.mock("@/lib/platform/telemetry/trace-rollups/managed", () => ({ insertsIgnoreViewErrors: jest.fn(async () => false) }));
const mockEmit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: (...a: unknown[]) => mockEmit(...a) }));
const mockPlace = jest.fn(async (..._a: unknown[]) => ({ organisationId: "org-1", projectId: "proj-1", databaseConfigId: "cfg-acme" }) as unknown);
jest.mock("@/lib/alerts/place", () => ({
	...jest.requireActual("@/lib/alerts/place"),
	alertPlaceOfTenant: (...a: unknown[]) => mockPlace(...a),
}));

import { readFileSync } from "fs";
import path from "path";
import { connectorDataCollector } from "@/lib/platform/common";
import { narrowOtlpRequest } from "@/lib/platform/collector/collection-filter";
import { ingestOtlp } from "@/lib/platform/otlp/write";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { recordsFromTraces } from "@/lib/platform/provenance/assemble";
import { DEFAULT_DATA_RETENTION } from "@/lib/platform/retention/model";
import { OPENSHELL_ATTRS, OPENSHELL_RULE_FIELDS, hasOpenShellSpans, isOpenShellSpanName } from "@/lib/platform/openshell/attributes";
import { notifyOpenShellSpans, openShellAlertGroups } from "@/lib/platform/openshell/alerts";
import { isSpanRuleField } from "@/lib/alerts/span-rules/attributes";
import { signalFromTraceRow, signalMatches, groupOf } from "@/lib/alerts/span-rules/match";
import { alertRuleTemplates } from "@/lib/alerts/rules/templates";
import { parseConditions, parseGroupBy } from "@/lib/alerts/span-rules/params";
import type { SpanCondition } from "@/lib/alerts/span-rules/fields";
import type { CollectionLevels } from "@/lib/platform/collector/collection-levels";

const insert = connectorDataCollector as jest.Mock;
const FIXTURE = readFileSync(path.join(__dirname, "fixtures", "openshell-traces.json"), "utf8");
const request = () => JSON.parse(FIXTURE) as Record<string, any>;
const spans = (req: Record<string, any>) => req.resourceSpans[0].scopeSpans[0].spans as Record<string, any>[];
const attr = (span: Record<string, any>, key: string) => span.attributes.find((kv: any) => kv.key === key)?.value;

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockResolvedValue({ err: null, data: {} });
});

describe("the attribute contract with the collector", () => {
	it("names every key the Go encoder writes", () => {
		const go = readFileSync(path.resolve(__dirname, "../../../../../../../cli/internal/collector/openshell/spans.go"), "utf8");
		const goKeys = new Set(Array.from(go.matchAll(/=\s*"(openshell\.[a-z_.]+)"/g)).map((m) => m[1]));
		const tsKeys = new Set(Object.values(OPENSHELL_ATTRS));
		expect(goKeys.size).toBeGreaterThan(20);
		expect(Array.from(goKeys).sort()).toEqual(Array.from(tsKeys).sort());
	});

	it("recognizes the spans the collector sends", () => {
		const req = request();
		expect(hasOpenShellSpans(req)).toBe(true);
		expect(spans(req).every((s) => isOpenShellSpanName(s.name))).toBe(true);
		expect(isOpenShellSpanName("openshell.bogus")).toBe(false);
		expect(hasOpenShellSpans({ resourceSpans: [{ scopeSpans: [{ spans: [{ name: "llm" }] }] }] })).toBe(false);
	});
});

describe("a person's narrowing", () => {
	const levels = (over: Partial<CollectionLevels>): CollectionLevels => ({ browsing: "off", network: "connections", contentCapture: "metadata_only", aiSoftware: "on", ...over }) as CollectionLevels;

	it("takes the path out below full content capture and keeps the decision", () => {
		const req = request();
		const withPath = spans(req).filter((s) => attr(s, OPENSHELL_ATTRS.httpPath));
		expect(withPath.length).toBeGreaterThan(0);
		narrowOtlpRequest("traces", req, () => levels({ contentCapture: "metadata_only" }));
		expect(spans(req).length).toBe(spans(request()).length);
		expect(spans(req).some((s) => attr(s, OPENSHELL_ATTRS.httpPath))).toBe(false);
		expect(spans(req).some((s) => attr(s, OPENSHELL_ATTRS.decision)?.stringValue === "deny")).toBe(true);
		// Root spans: kept even at minimal.
		const minimal = request();
		narrowOtlpRequest("traces", minimal, () => levels({ contentCapture: "minimal" }));
		expect(spans(minimal).length).toBe(spans(request()).length);
	});

	it("keeps the path at full", () => {
		const req = request();
		narrowOtlpRequest("traces", req, () => levels({ contentCapture: "full" }));
		expect(spans(req).some((s) => attr(s, OPENSHELL_ATTRS.httpPath)?.stringValue === "/repos/x/y/issues")).toBe(true);
	});

	it("drops a sandbox's decisions when the person's network collection is off", () => {
		const req = request();
		const summary = narrowOtlpRequest("traces", req, () => levels({ network: "off", contentCapture: "full" }));
		expect(spans(req)).toHaveLength(0);
		expect(summary.dropped).toBe(spans(request()).length);
	});
});

describe("the write path", () => {
	it("writes one trace row per decision into the tenant's otel_traces", async () => {
		const outcome = await ingestOtlp({ signal: "traces", bytes: Buffer.from(FIXTURE), contentType: "application/json", databaseConfigId: "cfg-acme" });
		expect(outcome).toMatchObject({ ok: true, accepted: 30 });
		const call = insert.mock.calls.find(([p]) => p.table === OTEL_TABLES.traces);
		expect(call?.[2]).toBe("cfg-acme");
		const rows = call![0].values as Record<string, any>[];
		expect(rows).toHaveLength(30);
		const denied = rows.filter((r) => r.SpanAttributes[OPENSHELL_ATTRS.decision] === "deny");
		expect(denied.length).toBeGreaterThanOrEqual(7);
		const post = rows.find((r) => r.SpanAttributes[OPENSHELL_ATTRS.httpMethod] === "POST")!;
		expect(post.SpanName).toBe("openshell.http");
		expect(post.ServiceName).toBe("openshell");
		expect(post.SpanAttributes).toMatchObject({
			[OPENSHELL_ATTRS.destHost]: "api.github.com",
			[OPENSHELL_ATTRS.destPort]: "443",
			[OPENSHELL_ATTRS.policyRule]: "github_readonly",
			[OPENSHELL_ATTRS.sandboxName]: "agent1",
			[OPENSHELL_ATTRS.agent]: "sleep",
		});
		// Nothing but the decision travelled.
		const all = JSON.stringify(rows);
		for (const banned of ["cmd_line", "/dev/null", "140.82.114.5", "CONNECT_L7", "credentials_injected", "mapping_id"]) expect(all).not.toContain(banned);
	});
});

describe("activity provenance", () => {
	const records = (storeActions: boolean) =>
		recordsFromTraces(request(), { tenantId: "cfg-acme", settings: { ...DEFAULT_DATA_RETENTION, storeActions }, now: Date.UTC(2026, 9, 23) });

	it("records each decision as evidence, denials as blocked by the policy", () => {
		const r = records(false);
		expect(r.every((x) => x.source === "openshell")).toBe(true);
		const denied = r.filter((x) => x.result === "denied");
		expect(denied.length).toBeGreaterThanOrEqual(7);
		expect(denied.every((x) => x.policyDecision === "block" && x.policySource === "openshell")).toBe(true);
		const post = r.find((x) => x.actionTool === "" && x.target.kind === "url" && x.result === "denied")!;
		expect(post.policyName).toBe("github_readonly");
		const allowed = r.find((x) => x.policyName === "github_readonly" && x.result === "success" && x.target.kind === "host")!;
		expect(allowed).toMatchObject({ policyDecision: "allow", actionType: "network", agent: "sleep", sessionId: "6b285808-0c37-403b-afc2-aebbf29481a0", runtime: "openshell", actionTool: "/usr/bin/curl" });
		expect(allowed.target).toMatchObject({ host: "api.github.com", resource: "api.github.com:443" });
		const reload = r.find((x) => x.actionType === "policy" && x.policyName.startsWith("c6cf5c5e"))!;
		expect(reload.result).toBe("success");
		expect(r.find((x) => x.actionType === "process")?.actionTool).toBe("sleep");
		// Without "Actions (tokenized)": no action text, no path in the target.
		expect(r.every((x) => x.actionText === "" && !x.target.resource.includes("/"))).toBe(true);
		expect(r.every((x) => /^[0-9a-f]{64}$/.test(x.recordHash))).toBe(true);
	});

	it("keeps the request's path in the record only when actions are kept and the path traveled", () => {
		const post = records(true).find((x) => x.target.kind === "url" && x.result === "denied")!;
		expect(post.actionText).toBe("POST api.github.com:443/repos/x/y/issues");
		expect(post.target.resource).toBe("api.github.com:443/repos/x/y/issues");
	});

	it("gives the same span the same record id", () => {
		expect(records(false).map((x) => x.recordId)).toEqual(records(false).map((x) => x.recordId));
	});
});

describe("event alerts", () => {
	it("groups denials by sandbox, destination and rule, and policy replacements by sandbox and policy", () => {
		const groups = openShellAlertGroups(request());
		const denied = groups.filter((g) => g.kind === "openshell.denied");
		const changed = groups.filter((g) => g.kind === "openshell.policy_changed");
		expect(changed).toHaveLength(1);
		expect(changed[0].attrs[OPENSHELL_ATTRS.policyHash]).toMatch(/^c6cf5c5e/);
		const github = denied.find((g) => g.attrs[OPENSHELL_ATTRS.destHost] === "api.github.com")!;
		expect(github.attrs[OPENSHELL_ATTRS.policyRule]).toBe("github_readonly");
		expect(denied.find((g) => g.attrs[OPENSHELL_ATTRS.destHost] === "169.254.169.254")).toBeDefined();
		// httpbin was refused as a name and as a connection: one alert, counted twice.
		expect(denied.filter((g) => g.attrs[OPENSHELL_ATTRS.destHost] === "httpbin.org").reduce((n, g) => n + g.count, 0)).toBeGreaterThanOrEqual(2);
		for (const g of groups) expect(JSON.stringify(g)).not.toContain("/repos/");
	});

	it("emits them for the tenant's organization and project, never with a path", async () => {
		await notifyOpenShellSpans("cfg-acme", request());
		expect(mockPlace).toHaveBeenCalledWith("cfg-acme");
		const kinds = mockEmit.mock.calls.map(([input]) => (input as any).kind);
		expect(kinds).toContain("openshell.denied");
		expect(kinds).toContain("openshell.policy_changed");
		for (const [input] of mockEmit.mock.calls as any[]) {
			expect(input).toMatchObject({ organisationId: "org-1", projectId: "proj-1" });
			expect(input.link).toMatch(/^\/compliance\/sandbox-decisions/);
			expect(JSON.stringify(input)).not.toContain("/repos/x/y");
		}
	});

	it("never throws", async () => {
		mockPlace.mockRejectedValueOnce(new Error("db down"));
		await expect(notifyOpenShellSpans("cfg-acme", request())).resolves.toBeUndefined();
	});
});

describe("span rules", () => {
	it("offers OpenShell fields a rule may use; the path only when configured", () => {
		for (const field of OPENSHELL_RULE_FIELDS) expect(isSpanRuleField(field, {})).toBe(true);
		expect(isSpanRuleField(OPENSHELL_ATTRS.httpPath, {})).toBe(false);
		expect(isSpanRuleField(OPENSHELL_ATTRS.httpPath, { SHIELD360_SIGNAL_ATTRIBUTES: OPENSHELL_ATTRS.httpPath })).toBe(true);
	});

	it("matches the templates against the rows the write path stores", async () => {
		await ingestOtlp({ signal: "traces", bytes: Buffer.from(FIXTURE), contentType: "application/json", databaseConfigId: "cfg-acme" });
		const rows = insert.mock.calls.find(([p]) => p.table === OTEL_TABLES.traces)![0].values as Record<string, unknown>[];
		const signals = rows.map(signalFromTraceRow);
		const template = (id: string) => alertRuleTemplates().find((t) => t.id === id)!;
		const denied = template("openshell_denied");
		const [condErr, conds] = parseConditions((denied.params as any).conditions, {});
		const [groupErr, groupBy] = parseGroupBy((denied.params as any).groupBy, {});
		expect([condErr, groupErr]).toEqual([null, null]);
		const hits = signals.filter((s) => signalMatches(s, conds as SpanCondition[]));
		expect(hits.length).toBeGreaterThanOrEqual(7);
		expect(groupOf(hits[0], groupBy as string[])[OPENSHELL_ATTRS.sandboxName]).toBe("agent1");
		const policy = template("openshell_policy_changed");
		const [pcErr, pc] = parseConditions((policy.params as any).conditions, {});
		expect(pcErr).toBeNull();
		expect(signals.filter((s) => signalMatches(s, pc as SpanCondition[]))).toHaveLength(1);
	});
});
