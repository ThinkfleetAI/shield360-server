/**
 * @jest-environment node
 *
 * SHIELD: activity provenance — where records go beyond the page: the SIEM
 * export (OCSF API Activity), the detection catalogue (signal and
 * templates), and the tool-argument summary ingest makes actions from.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));

import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { provenanceToOcsf } from "@/lib/platform/siem/ocsf";
import { provenanceQuery, streamsFor } from "@/lib/platform/siem/sources";
import { SIEM_CATEGORIES } from "@/lib/platform/siem/types";
import { bucketQuery } from "@/lib/platform/detections/query";
import { signalByKey } from "@/lib/platform/detections/signals";
import { detectionTemplate } from "@/lib/platform/detections/templates";
import { actionFromArguments } from "@/lib/platform/retention/content";

const TENANT = "cfg_tenant_a";

describe("SIEM export", () => {
	it("is a category with a stream per environment, read in arrival order and scoped to the tenant", () => {
		expect(SIEM_CATEGORIES).toContain("agent_activity");
		expect(streamsFor(["agent_activity"], [{ id: TENANT, projectId: "p1", environment: "production" }])).toEqual([
			{ key: `provenance.${TENANT}`, kind: "provenance", databaseConfigId: TENANT, projectId: "p1", environment: "production" },
		]);
		const q = provenanceQuery(TENANT, { t: "2026-09-20T10:00:00.000Z", id: "x'; DROP" }, 100);
		expect(q).toContain(tenantPredicate(TENANT));
		expect(q).toContain("ORDER BY ingested_at, record_id");
		expect(q).not.toContain("DROP");
	});

	it("maps a record to an OCSF API Activity event", () => {
		const event = provenanceToOcsf(
			{
				record_id: "0123456789abcdef0123456789abcdef",
				occurred_ms: 1790000000000,
				agent: "claude-code",
				action_type: "cloud_cli",
				action_tool: "Bash",
				action_text: "aws iam attach-user-policy --token [password:fp_01234567]",
				target_kind: "cloud",
				target_resource: "bob",
				host_name: "ana-mbp",
				initiating_human: "ana",
				acting_principal: "claude-code",
				privilege_level: "admin",
				result: "success",
				exit_code: 0,
			},
			{ organisationId: "org_a", databaseConfigId: TENANT }
		);
		expect(event).toMatchObject({ category: "agent_activity", kind: "agent_activity.cloud_cli", severity: "medium", host: "ana-mbp", user: "ana" });
		expect(event.ocsf).toMatchObject({ class_uid: 6003, class_name: "API Activity", activity_id: 99, type_uid: 600399, status: "Success", status_code: "0" });
		expect(event.ocsf.api).toMatchObject({ operation: "cloud_cli", service: { name: "Bash" } });
		expect(JSON.stringify(event)).toContain("[password:fp_01234567]");
	});
});

describe("detections", () => {
	it("offers agent actions as a signal, its tokenized text filterable but never selected", () => {
		const signal = signalByKey("agent_actions")!;
		expect(signal).toMatchObject({ tenancy: "column", permission: "provenance.read", final: true });
		expect(signal.fields.action_text.filterOnly).toBe(true);
		for (const field of ["action_type", "target_host", "privilege_level", "result", "policy_decision", "cost_usd"]) expect(signal.fields[field]).toBeDefined();
	});

	it("turns 'privileged cloud command by an agent' into a tenant-scoped query", () => {
		const template = detectionTemplate("privileged-cloud-command-by-agent")!;
		expect(template).toBeDefined();
		const signal = signalByKey("agent_actions")!;
		const q = bucketQuery(template.definition as never, signal, { tenantId: TENANT }, { end: new Date("2026-10-01T00:00:00Z"), windowMinutes: 15, totalBuckets: 1, evalBuckets: 1 });
		expect(q).toContain(tenantPredicate(TENANT));
		expect(q).toContain("action_type IN ('cloud_cli', 'k8s', 'iac')");
		expect(q).toContain("privilege_level IN ('admin', 'root')");
		expect(q).toContain("action_type NOT IN ('session', 'approval')");
		for (const key of ["agent-touches-secret-files", "agent-denied-actions-spike", "agent-session-cost-runaway"]) expect(detectionTemplate(key)).toBeDefined();
	});
});

describe("actions made from tool arguments at ingest", () => {
	it("take the command, path, URL or query, and never a body", () => {
		expect(actionFromArguments(JSON.stringify({ file_path: "/repo/.env", content: "SECRET=1" }))).toBe("/repo/.env");
		expect(actionFromArguments(JSON.stringify({ command: "ls -la", description: "list" }))).toBe("ls -la");
		expect(actionFromArguments(JSON.stringify({ owner: "acme", repo: "api", body: "long text", title: "Bug" }))).toBe('{"owner":"acme","repo":"api","title":"Bug"}');
		expect(actionFromArguments(JSON.stringify({ content: "only a body" }))).toBe("");
		expect(actionFromArguments("not json at all")).toBe("not json at all");
	});
});
