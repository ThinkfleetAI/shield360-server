/**
 * @jest-environment node
 *
 * SHIELD: alerts as code — the Prometheus rule file routes: who may preview,
 * import and export; that import re-reads the file and creates only the
 * picked rules that map, in the caller's own project and config; that bad
 * input is a 400; and that export holds to the caller's project.
 */
const { createAlertsDb } = require("../../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Prom from "@/app/api/alerting/rules/prometheus/route";
import * as Preview from "@/app/api/alerting/rules/prometheus/preview/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import getMessage from "@/constants/messages";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const m = getMessage();
let db: any;

function as(permissions: string[]) {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_admin", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
}

function req(method: string, path: string, text = "") {
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: () => null },
		json: async () => JSON.parse(text),
		text: async () => text,
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request) {
	const response = await handler(request, { params: {} });
	const text = await response.text();
	let body: any = text;
	try {
		body = JSON.parse(text);
	} catch {
		// YAML.
	}
	return { status: response.status as number, body, headers: response.headers as Headers };
}

const CALLS = "traces_span_metrics_calls_total";
const FILE = `groups:
  - name: checkout
    rules:
      - alert: CheckoutErrors
        expr: sum(rate(${CALLS}{service_name="checkout", status_code="STATUS_CODE_ERROR"}[5m])) / sum(rate(${CALLS}{service_name="checkout"}[5m])) > 0.05
        labels: { severity: critical }
      - alert: InstanceDown
        expr: up == 0
      - alert: SlowCheckout
        expr: histogram_quantile(0.95, sum by (le) (rate(traces_span_metrics_duration_milliseconds_bucket{service_name="checkout"}[5m]))) > 800
`;

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" }, { id: "proj_a2", organisationId: "org_a", name: "A2" }, { id: "proj_b", organisationId: "org_b", name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a2", projectId: "proj_a2" }, { id: "cfg_b", projectId: "proj_b" });
	db.user.rows.push({ id: "user_admin", email: "admin@a.example" });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("permissions", () => {
	it("refuses callers who are not signed in", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await call(Prom.GET, req("GET", "/api/alerting/rules/prometheus"))).status).toBe(401);
		expect((await call(Preview.POST, req("POST", "/api/alerting/rules/prometheus/preview", FILE))).status).toBe(401);
	});

	it("lets alerts.read export but not preview or import", async () => {
		as(["alerts.read"]);
		expect((await call(Prom.GET, req("GET", "/api/alerting/rules/prometheus"))).status).toBe(200);
		expect((await call(Preview.POST, req("POST", "/api/alerting/rules/prometheus/preview", FILE))).status).toBe(403);
		expect((await call(Prom.POST, req("POST", "/api/alerting/rules/prometheus", JSON.stringify({ yaml: FILE, indexes: [0] })))).status).toBe(403);
		expect(db.alertRule.rows).toHaveLength(0);
	});

	it("refuses a role without alerts.read the export", async () => {
		as(["metrics.read"]);
		expect((await call(Prom.GET, req("GET", "/api/alerting/rules/prometheus"))).status).toBe(403);
	});

	it("refuses a data source outside the caller's organization", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(Prom.GET, req("GET", "/api/alerting/rules/prometheus"))).status).toBe(403);
		expect((await call(Prom.POST, req("POST", "/api/alerting/rules/prometheus", JSON.stringify({ yaml: FILE, indexes: [0] })))).status).toBe(403);
		expect(db.alertRule.rows).toHaveLength(0);
	});
});

describe("preview", () => {
	it("says what each rule imports as, or why it cannot, and saves nothing", async () => {
		const { status, body } = await call(Preview.POST, req("POST", "/api/alerting/rules/prometheus/preview", FILE));
		expect(status).toBe(200);
		expect(body.data.importable).toBe(2);
		expect(body.data.items.map((i: any) => [i.alert, i.ok])).toEqual([
			["CheckoutErrors", true],
			["InstanceDown", false],
			["SlowCheckout", true],
		]);
		expect(body.data.items[1].reason).toBe(m.PROM_REASON_COMPARISON);
		expect(body.data.items[0].body).toBeUndefined();
		expect(db.alertRule.rows).toHaveLength(0);
	});

	it("answers 400 to a file that is not a rule file", async () => {
		for (const text of ["", "groups: [", "a: &a [1]\nb: *a\ngroups: []", "x".repeat(600 * 1024)]) {
			const { status, body } = await call(Preview.POST, req("POST", "/api/alerting/rules/prometheus/preview", text));
			expect(status).toBe(400);
			expect(body.err).toMatch(/^This rule file cannot be imported/);
		}
	});
});

describe("import", () => {
	it("creates only the picked rules that map, in the caller's project and config, with no channels", async () => {
		const { status, body } = await call(Prom.POST, req("POST", "/api/alerting/rules/prometheus", JSON.stringify({ yaml: FILE, indexes: [0, 1, 2, 7] })));
		expect(status).toBe(201);
		expect(body.data.created.map((c: any) => [c.index, c.name])).toEqual([
			[0, "CheckoutErrors"],
			[2, "SlowCheckout"],
		]);
		expect(body.data.failed).toEqual([
			{ index: 1, alert: "InstanceDown", reason: m.PROM_REASON_COMPARISON },
			{ index: 7, alert: "", reason: m.PROM_IMPORT_NO_SUCH_RULE },
		]);
		expect(db.alertRule.rows).toHaveLength(2);
		for (const row of db.alertRule.rows) expect(row).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", type: "span_health", channelIds: [] });
		expect(db.alertRule.rows.find((r: any) => r.name === "CheckoutErrors")).toMatchObject({ severity: "critical", params: { metric: "error_rate", threshold: 0.05 } });
		expect(mocked(writeAuditEvent).mock.calls.map(([r]) => [r.outcome])).toEqual([["success"]]);
	});

	it("takes nothing but the file and the numbers from the body", async () => {
		const body = JSON.stringify({ yaml: FILE, indexes: [0], projectId: "proj_b", databaseConfigId: "cfg_b", organisationId: "org_b", rules: [{ type: "spend_over" }] });
		expect((await call(Prom.POST, req("POST", "/api/alerting/rules/prometheus", body))).status).toBe(201);
		expect(db.alertRule.rows).toHaveLength(1);
		expect(db.alertRule.rows[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", type: "span_health" });
	});

	it("answers 400 to malformed JSON and bodies that are not an import", async () => {
		const bad = await call(Prom.POST, req("POST", "/api/alerting/rules/prometheus", "{not json"));
		expect(bad.status).toBe(400);
		expect(bad.body.err).toBe(m.ALERT_INVALID_JSON);
		for (const body of [[], { yaml: FILE }, { yaml: FILE, indexes: [] }, { yaml: FILE, indexes: ["0"] }, { yaml: FILE, indexes: [-1] }, { yaml: FILE, indexes: [1.5] }, { yaml: 3, indexes: [0] }]) {
			const { status, body: res } = await call(Prom.POST, req("POST", "/api/alerting/rules/prometheus", JSON.stringify(body)));
			expect(status).toBe(400);
			expect(res.err).toBe(m.PROM_IMPORT_INVALID_BODY);
		}
		const notYaml = await call(Prom.POST, req("POST", "/api/alerting/rules/prometheus", JSON.stringify({ yaml: "groups: [", indexes: [0] })));
		expect(notYaml.status).toBe(400);
		expect(db.alertRule.rows).toHaveLength(0);
	});
});

describe("export", () => {
	it("exports only the caller's project's rules, and names what it cannot export", async () => {
		const now = new Date();
		const row = (id: string, projectId: string, organisationId: string, name: string, type: string, params: object) => ({
			id,
			organisationId,
			projectId,
			name,
			type,
			params,
			channelIds: [],
			enabled: true,
			severity: "warning",
			cooldownMinutes: 60,
			fireAfter: 1,
			resolveAfter: 1,
			createdAt: now,
			updatedAt: now,
		});
		const span = { metric: "request_count", operator: "lt", threshold: 1, windowSec: 600, groupBy: [], conditions: [], minSamples: 0 };
		db.alertRule.rows.push(
			row("r1", "proj_a", "org_a", "Checkout traffic", "span_health", span),
			row("r2", "proj_a", "org_a", "Spend", "spend_over", { amount: 10, windowHours: 24 }),
			row("r3", "proj_a2", "org_a", "Other project", "span_health", span),
			row("r4", "proj_b", "org_b", "Other org", "span_health", span)
		);
		const { status, body, headers } = await call(Prom.GET, req("GET", "/api/alerting/rules/prometheus"));
		expect(status).toBe(200);
		expect(headers.get("Content-Type")).toMatch(/yaml/);
		expect(headers.get("Content-Disposition")).toMatch(/attachment; filename="shield360-alert-rules-\d{4}-\d{2}-\d{2}\.yaml"/);
		expect(body).toContain("alert: CheckoutTraffic");
		expect(body).toContain(`sum(increase(${CALLS}[10m])) < 1`);
		expect(body).toContain(`# Not exported (1)`);
		expect(body).not.toContain("Other project");
		expect(body).not.toContain("Other org");
	});
});
