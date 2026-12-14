/**
 * @jest-environment node
 *
 * SHIELD: workspace detail drawers — the reads a workspace's side panels make
 * of a record another workspace owns (lib/modules/routes.ts
 * WORKSPACE_DETAIL_READS) are answered for a person holding only the panel's
 * workspace and nobody else, never a write; Finance opens a person on its own
 * page (WORKSPACE_QUERY_MIRRORS); the page gate refuses
 * a page outside the person's workspaces whatever the plan holds; and the
 * server-side cuts keep only the fields their panels show.
 */
const mockPlan = { modules: ["observability", "developer", "security", "finance", "compliance"] as string[] };
jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => true,
	holdsModule: jest.fn(async (_org: string, module: string) => mockPlan.modules.includes(module)),
}));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/workspaces/groups", () => ({ groupWorkspacesFor: jest.fn(async () => []) }));

import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { moduleAccessOf } from "@/lib/modules/access";
import { refuseMissingModule } from "@/lib/modules/enforcement";
import { WORKSPACE_DETAIL_READS } from "@/lib/modules/routes";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { caseSummaryOf, findingSummaryOf, isSpanId, isTraceId, traceCostOf } from "@/lib/workspaces/detail-summaries";
import { hrefInWorkspace } from "@/lib/workspaces/routes";
import type { CaseView } from "@/lib/platform/cases/types";
import type { FindingView } from "@/lib/platform/governance/findings/types";

const API_ROOT = join(__dirname, "../../../app/api");
const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method, ...(method === "GET" ? {} : { body: "{}" }) });
const holding = (...workspaces: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({
		kind: "user",
		userId: "u1",
		organisationId: "org-1",
		roleKey: "custom",
		permissions: new Set(workspaces.map((w) => `workspace.${w}`)),
	});
const status = async (path: string, method = "GET") => (await refuseMissingModule(req(path, method), "org-1"))?.status ?? 200;

beforeEach(() => {
	(currentPrincipal as jest.Mock).mockReset();
	mockPlan.modules = ["observability", "developer", "security", "finance", "compliance"];
});

describe("the detail reads", () => {
	it("are reads only: GET or a read's POST, and no handler behind them records a change", () => {
		for (const route of WORKSPACE_DETAIL_READS) {
			expect(route.methods).toHaveLength(1);
			expect(["GET", "POST"]).toContain(route.methods[0]);
			const file = join(API_ROOT, route.path.replace(/^\/api\//, "").replace(/\*/g, "[id]"), "route.ts");
			if (!existsSync(file)) continue;
			const handler = new RegExp(`export const ${route.methods[0]} = ([^\\n]*)`).exec(readFileSync(file, "utf8"))?.[1] ?? "";
			expect(handler).not.toMatch(/withAudit/);
		}
	});
});

describe("Security's app page (Engineering's problems, SLOs and flags)", () => {
	const READS: [string, string][] = [
		["/api/telemetry/problems/p1", "GET"],
		["/api/telemetry/slos", "GET"],
		["/api/telemetry/slos/s1", "GET"],
		["/api/telemetry/services/flags", "GET"],
		["/api/flags", "GET"],
		["/api/flags/f1", "GET"],
	];

	it.each(READS)("answers a Security-only person %s %s", async (path, method) => {
		holding("security");
		expect(await status(path, method)).toBe(200);
	});

	it.each([
		["/api/telemetry/slos/s1", "PATCH"],
		["/api/telemetry/slos/s1", "DELETE"],
		["/api/telemetry/slos", "POST"],
		["/api/telemetry/slos/suggest", "GET"],
		["/api/telemetry/slos/openslo", "GET"],
		["/api/flags/f1", "PATCH"],
		["/api/flags/f1/toggle", "POST"],
		["/api/flags", "POST"],
		["/api/flags/segments", "GET"],
		["/api/flags/experiments", "GET"],
		["/api/telemetry/problems", "GET"],
	])("still refuses a Security-only person %s %s", async (path, method) => {
		holding("security");
		expect(await status(path, method)).toBe(403);
	});

	it("refuses the reads to someone holding only Finance", async () => {
		holding("finance");
		for (const [path, method] of READS) expect([path, await status(path, method)]).toEqual([path, 403]);
	});

	it("needs the plan to hold Security for a Security-only person", async () => {
		holding("security");
		mockPlan.modules = ["finance"];
		expect(await status("/api/flags/f1")).toBe(402);
	});
});

describe("Engineering's rule panel (Security's rules)", () => {
	it("answers an Engineering-only person one rule, never the list, a change or the detections", async () => {
		holding("engineering");
		expect(await status("/api/rule-engine/rules/r1")).toBe(200);
		expect(await status("/api/rule-engine/rules")).toBe(403);
		expect(await status("/api/rule-engine/entities")).toBe(403);
		expect(await status("/api/rule-engine/rules/r1", "PUT")).toBe(403);
		expect(await status("/api/rule-engine/rules/r1", "DELETE")).toBe(403);
		expect(await status("/api/rule-engine/detections/d1")).toBe(403);
	});

	it("refuses the rule to Finance", async () => {
		holding("finance");
		expect(await status("/api/rule-engine/rules/r1")).toBe(403);
	});

	it("gates every rule read now: no handler is left without the module gate", () => {
		for (const file of ["rule-engine/rules/route.ts", "rule-engine/rules/[id]/route.ts", "rule-engine/entities/route.ts"]) {
			const source = readFileSync(join(API_ROOT, file), "utf8");
			// Next.js 15 routes with params are wrapped in withResolvedParams first.
			expect(source).toMatch(/export const GET = (withResolvedParams\()?withModuleAccess\(GETHandler\)/);
			expect(source).not.toMatch(/export async function GET/);
		}
	});
});

describe("Finance's session panel (Developer's sessions)", () => {
	it("answers a Finance-only person the sessions list and one session's cost, nothing else of coding agents", async () => {
		holding("finance");
		expect(await status("/api/coding-agents/sessions", "POST")).toBe(200);
		expect(await status("/api/coding-agents/sessions/s1/digest")).toBe(200);
		expect(await status("/api/coding-agents/sessions/summary", "POST")).toBe(403);
		expect(await status("/api/coding-agents/users", "POST")).toBe(403);
		expect(await status("/api/coding-agents/sessions", "DELETE")).toBe(403);
	});

	it("refuses them to Security-only people", async () => {
		holding("security");
		expect(await status("/api/coding-agents/sessions/s1/digest")).toBe(403);
	});
});

describe("a person's name in Finance and Security", () => {
	it("opens their spend in Finance and their visibility in Security", () => {
		expect(hrefInWorkspace("finance", "/visibility/person?user=jane%40acme.com")).toBe("/costs?user=jane%40acme.com");
		expect(hrefInWorkspace("finance", "/visibility/computer?host=lt-42")).toBe("/costs?host=lt-42");
		expect(hrefInWorkspace("engineering", "/visibility/person?user=jane")).toBeNull();
		expect(hrefInWorkspace("security", "/visibility/person?user=jane")).toBe("/visibility/person?user=jane");
	});

	it("opens nothing for a link without the name", () => {
		expect(hrefInWorkspace("finance", "/visibility/person")).toBeNull();
	});
});

describe("the page gate", () => {
	const snapshot = (granted: string[], workspaces?: string[]): ModuleAccessSnapshot =>
		({ enforced: true, granted, channel: "hosted", auditor: false, grants: [], discover: [], seatWarnings: [], ...(workspaces ? { workspaces } : {}) }) as unknown as ModuleAccessSnapshot;

	it("refuses Security's logs and traces to an Engineering-only role whose plan holds Security", () => {
		const access = moduleAccessOf(snapshot(["observability", "developer", "security"], ["engineering"]));
		for (const page of ["/security/logs", "/security/traces", "/security/traces?selected=abc", "/cases", "/visibility/people"]) expect([page, access.workspaceRefusedFor(page)]).toEqual([page, "security"]);
		for (const page of ["/logs", "/logs/traces", "/telemetry/services", "/settings", "/command", "/"]) expect([page, access.workspaceRefusedFor(page)]).toEqual([page, null]);
	});

	it("refuses nothing when the person reaches every workspace, and follows groups' grants", () => {
		expect(moduleAccessOf(snapshot(["security"])).workspaceRefusedFor("/security/logs")).toBeNull();
		expect(moduleAccessOf(snapshot(["security", "observability"], ["engineering", "security"])).workspaceRefusedFor("/security/logs")).toBeNull();
		expect(moduleAccessOf(snapshot(["finance"], ["finance"])).workspaceRefusedFor("/logs")).toBe("observability");
	});
});

describe("the server-side cuts", () => {
	it("keep a case to its state", () => {
		const view = {
			id: "c1",
			title: "T",
			description: "names Jane",
			severity: "high",
			status: "new",
			dismissReason: null,
			resolution: "Jane",
			source: "manual",
			assigneeUserId: "u2",
			slaDueAt: "2026-11-20",
			breached: true,
			subjectType: "person",
			subjectAlias: "3f9a1c",
			riskScore: 9,
			detectionRuleId: "d1",
			templateKey: null,
			findingId: "f1",
			evidenceCount: 2,
			createdByUserId: "u2",
			createdAt: "a",
			updatedAt: "b",
			closedAt: null,
		} as CaseView;
		expect(JSON.stringify(caseSummaryOf(view))).not.toMatch(/Jane|3f9a1c|u2|person/);
	});

	it("keep a finding to its state and controls", () => {
		const view = { id: "f1", source: "security_case", framework: "iso", controlIds: ["A.1"], title: "T", severity: "low", status: "open", dueDate: "2026-12-01", owner: "Jane", containment: "Jane", rootCause: "Jane", actionPlan: "Jane", actionDoneAt: null, createdAt: "a", closedAt: null } as unknown as FindingView;
		expect(JSON.stringify(findingSummaryOf(view))).not.toMatch(/Jane/);
	});

	it("total a trace's cost by model, with its root and example spans", () => {
		const cost = traceCostOf(
			"t1",
			[
				{ model: "gpt-4o", calls: "2", cost: "0.5", input_tokens: "100", output_tokens: "50", started_at: "2026-11-17 10:00:00" },
				{ model: "claude", calls: 1, cost: 1, input_tokens: 10, output_tokens: 5, started_at: "2026-11-17 09:59:00" },
			],
			[
				{ service: "api", operation: "POST /chat", entry: "POST /chat", duration_ns: 2_000_000_000, is_root: 1, is_example: 0 },
				{ service: "api", operation: "chat gpt-4o", duration_ns: 500_000_000, model: "gpt-4o", cost: 0.25, is_root: 0, is_example: 1 },
			]
		);
		expect(cost).toMatchObject({ service: "api", entry: "POST /chat", calls: 3, cost: 1.5, inputTokens: 110, outputTokens: 55, durationMs: 2000, startedAt: "2026-11-17 09:59:00" });
		expect(cost?.models.map((m) => m.model)).toEqual(["claude", "gpt-4o"]);
		expect(cost?.example).toMatchObject({ operation: "chat gpt-4o", cost: 0.25, durationMs: 500 });
		expect(traceCostOf("t1", [], [])).toBeNull();
	});

	it("accept only trace and span ids", () => {
		expect(isTraceId("0123456789abcdef0123456789abcdef")).toBe(true);
		expect(isTraceId("0123456789abcdef")).toBe(true);
		expect(isTraceId("x' OR 1=1")).toBe(false);
		expect(isSpanId("0123456789abcdef")).toBe(true);
		expect(isSpanId("0123456789abcdef0")).toBe(false);
	});
});
