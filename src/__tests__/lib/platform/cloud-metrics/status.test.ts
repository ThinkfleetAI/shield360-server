/** @jest-environment node */
// The dashboard validator pulls in the query engine; its database side is not needed here.
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/rbac/permissions", () => ({ allows: jest.fn(), allowsOrganisationWide: jest.fn(), currentPrincipal: jest.fn() }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseModuleForCaller: jest.fn() }));

import * as en from "@/constants/messages/en";
import { cloudDashboard, cloudDashboardTitle, findSavedDashboard } from "@/lib/platform/cloud-metrics/dashboards";
import { accountsOf, fixesOf, healthOf, nextPullAt, serviceIsEmpty, servicesOf, type ConnectionLike } from "@/lib/platform/cloud-metrics/status";
import { validateDefinition } from "@/lib/query-dashboards/validate";

// SHIELD: cloud metrics — what the Cloud page says about a connection
// (health, next pull, the fix for each problem) and the per-connection
// panels and saved-dashboard lookup it shares with Save as dashboard.

const ROLE = "arn:aws:iam::123456789012:role/Shield360CloudMetrics";
const aws = (over: Partial<ConnectionLike> = {}): ConnectionLike => ({
	cloud: "aws",
	enabled: true,
	settings: { roleArn: ROLE, regions: "us-east-1", services: "ec2,eks", externalId: "shield360-p-abc", syncMinutes: "15" },
	lastPull: { at: "2026-12-02T10:00:00.000Z", ok: true, message: "ok", points: 10, resources: 2, byService: { ec2: 2, eks: 1 }, errors: [] },
	...over,
});

describe("health and schedule", () => {
	it("names each state", () => {
		expect(healthOf(aws({ settings: { regions: "us-east-1" } }))).toBe("setup");
		expect(healthOf(aws({ enabled: false }))).toBe("paused");
		expect(healthOf(aws({ lastPull: null }))).toBe("waiting");
		expect(healthOf(aws({ lastPull: { at: "2026-12-02T10:00:00.000Z", ok: false, message: "x" } }))).toBe("error");
		expect(healthOf(aws({ lastPull: { at: "2026-12-02T10:00:00.000Z", ok: true, message: "x", errors: ["rds (us-east-1): x"] } }))).toBe("warning");
		expect(healthOf(aws())).toBe("healthy");
	});

	it("knows the next pull, and retries a failed one within the hour", () => {
		expect(nextPullAt(aws())).toBe(Date.parse("2026-12-02T10:15:00.000Z"));
		expect(nextPullAt(aws({ settings: { ...aws().settings, syncMinutes: "60" }, lastPull: { at: "2026-12-02T10:00:00.000Z", ok: false } }))).toBe(Date.parse("2026-12-02T11:00:00.000Z"));
		expect(nextPullAt(aws({ enabled: false }))).toBeNull();
		expect(nextPullAt(aws({ lastPull: null }))).toBeNull();
	});

	it("reads the services chosen, or the defaults", () => {
		expect(servicesOf(aws())).toEqual(["ec2", "eks"]);
		expect(servicesOf(aws({ settings: {} }))).toContain("ec2");
	});

	it("keeps a connection's charts to its own account", () => {
		expect(accountsOf(aws())).toEqual(["123456789012"]);
		expect(accountsOf(aws({ settings: {} }))).toEqual([]);
		expect(accountsOf({ cloud: "gcp", settings: { projects: "prod-123456, stage-123456" } })).toEqual(["prod-123456", "stage-123456"]);
		expect(accountsOf({ cloud: "azure", settings: { subscriptions: "x" } })).toEqual([]);
	});
});

describe("fixes", () => {
	it("groups a missing AWS permission across services and regions, with the policy", () => {
		const denied = "User: arn:aws:sts::123456789012:assumed-role/Shield360CloudMetrics/s is not authorized to perform: cloudwatch:GetMetricData";
		const fixes = fixesOf(aws({ lastPull: { ok: false, message: `ec2 (us-east-1): ${denied}`, errors: [`ec2 (us-east-1): ${denied}`, `eks (us-west-2): ${denied}`] } }));
		expect(fixes).toHaveLength(1);
		expect(fixes[0]).toMatchObject({ kind: "aws_permission", action: "cloudwatch:GetMetricData", where: ["ec2 (us-east-1)", "eks (us-west-2)"] });
		expect(fixes[0].code?.text).toContain("put-role-policy --role-name Shield360CloudMetrics");
		expect(fixes[0].code?.text).toContain("cloudwatch:GetMetricData");
	});

	it("explains a role that cannot be assumed with the trust policy", () => {
		const fixes = fixesOf(aws({ lastPull: { ok: false, message: `Assuming ${ROLE} failed: AccessDenied`, errors: [] } }), { principalArn: "arn:aws:iam::111122223333:role/console" });
		expect(fixes[0].kind).toBe("aws_assume_role");
		expect(fixes[0].code?.text).toContain("shield360-p-abc");
	});

	it("says Container Insights is off when EKS read nothing", () => {
		const fixes = fixesOf(aws({ lastPull: { ok: true, message: "ok", byService: { ec2: 2, eks: 0 }, errors: [] } }));
		expect(fixes.map((f) => f.kind)).toEqual(["aws_container_insights"]);
		expect(serviceIsEmpty(aws({ lastPull: { ok: true, byService: { eks: 0 } } }), "eks")).toBe(true);
		expect(serviceIsEmpty(aws(), "eks")).toBe(false);
	});

	it("covers Azure, Google Cloud, throttling, allowance and the rest", () => {
		const azure: ConnectionLike = { cloud: "azure", enabled: true, settings: { clientId: "c", subscriptions: "11111111-1111-1111-1111-111111111111" }, lastPull: { ok: false, message: "vm (s): AuthorizationFailed: no read", errors: [] } };
		expect(fixesOf(azure)[0]).toMatchObject({ kind: "azure_permission" });
		expect(fixesOf(azure)[0].code?.text).toContain('--role "Monitoring Reader"');
		expect(fixesOf({ ...azure, lastPull: { ok: false, message: "AADSTS7000215: Invalid client secret" } })[0].kind).toBe("azure_credentials");
		const gcp: ConnectionLike = { cloud: "gcp", enabled: true, settings: { projects: "prod-123456" }, lastPull: { ok: false, message: "compute (prod-123456): PERMISSION_DENIED" } };
		expect(fixesOf(gcp)[0].kind).toBe("gcp_permission");
		expect(fixesOf(aws({ lastPull: { ok: true, errors: ["ec2 (us-east-1): Rate exceeded"] } }))[0].kind).toBe("throttled");
		expect(fixesOf(aws({ lastPull: { ok: false, overAllowance: true, message: "Paused: this organization is over its monthly telemetry allowance." } }))[0].kind).toBe("allowance");
		expect(fixesOf(aws({ lastPull: { ok: false, message: "No database in production to write to." } }))[0].kind).toBe("no_database");
		expect(fixesOf(aws({ lastPull: { ok: false, message: "something odd" } }))[0]).toMatchObject({ kind: "other", detail: "something odd" });
		expect(fixesOf(aws())).toEqual([]);
	});
});

describe("panels and saved dashboards", () => {
	it("scopes every panel to the connection's account, and stays a valid dashboard", () => {
		const board = cloudDashboard("aws", "ec2", { accounts: ["123456789012"], connectionName: "Prod AWS" })!;
		expect(board.title).toBe("Amazon EC2 · Prod AWS (cloud metrics)");
		expect(board.definition.panels.map((p) => (p.type === "query" ? p.query.queries[0] : null))).toEqual(
			expect.arrayContaining([expect.objectContaining({ expr: 'max by (resource) (aws_ec2_cpu_utilization{account="123456789012"})' })])
		);
		expect(() => validateDefinition(board.definition)).not.toThrow();
		const two = cloudDashboard("gcp", "compute", { accounts: ["a-123456", "b-123456"] })!;
		expect(two.definition.panels[0].type === "query" && two.definition.panels[0].query.queries[0]).toMatchObject({ expr: expect.stringContaining('{account=~"a-123456|b-123456"}') });
		expect(() => validateDefinition(two.definition)).not.toThrow();
	});

	it("titles charts readably", () => {
		expect(en.CLOUD_METRICS_METRIC_LABEL("aws.ec2.cpu_utilization")).toBe("CPU utilization");
		expect(en.CLOUD_METRICS_METRIC_LABEL("aws.alb.target_5xx_count")).toBe("Target 5xx count");
		expect(en.CLOUD_METRICS_METRIC_LABEL("gcp.cloudrun.request_latency_p95")).toBe("Request latency (p95)");
	});

	it("finds the dashboard already saved for a connection and service, including one saved before titles named the connection", () => {
		const list = [
			{ id: "a", title: cloudDashboardTitle("aws", "rds", "Prod AWS") },
			{ id: "b", title: cloudDashboardTitle("aws", "ec2") },
		];
		expect(findSavedDashboard(list, "aws", "rds", "Prod AWS")?.id).toBe("a");
		expect(findSavedDashboard(list, "aws", "ec2", "Prod AWS")?.id).toBe("b");
		expect(findSavedDashboard(list, "aws", "lambda", "Prod AWS")).toBeNull();
	});
});
