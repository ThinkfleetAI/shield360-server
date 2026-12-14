/**
 * @jest-environment node
 *
 * SHIELD: security — platform authorization boundaries fixed together:
 *
 * - /api/chat/health and /api/evaluation/auto are cron jobs and answer to the
 *   cron secret alone (the evaluation run used to take a member permission,
 *   which refused the cron and let a member name any tenant's config by id).
 * - /api/evaluation/[spanId] needs evaluation.read to read and evaluation.run
 *   to run (it answered any signed-in member before).
 * - /api/pricing/[spanId] needs a member of an organisation with pricing access.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	withLicensedChange: (h: unknown) => h,
}));
jest.mock("@/lib/modules/enforcement", () => ({
	withModuleAccess: (h: unknown) => h,
	refuseMissingModule: jest.fn(async () => null),
	guardModule: (h: unknown) => h,
}));
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: (h: unknown) => h }));
jest.mock("@/lib/posthog", () => ({ __esModule: true, default: { fireEvent: jest.fn() } }));
jest.mock("@/lib/platform/evaluation", () => ({
	autoEvaluate: jest.fn(async () => ({ success: true })),
	getEvaluationsForSpanId: jest.fn(async () => ({ data: [] })),
	setEvaluationsForSpanId: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/lib/platform/pricing", () => ({ setPricingForSpanId: jest.fn(async () => ({ success: true })) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findMany: jest.fn(async () => [{ id: "cfg_other_tenant" }]) } },
}));
jest.mock("@/lib/platform/chat/health", () => ({ getChatHealth: jest.fn(async () => ({ ok: false, provider: "p", model: "m", error: "e" })) }));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));

import * as ChatHealth from "@/app/api/chat/health/route";
import * as EvaluationAuto from "@/app/api/evaluation/auto/route";
import * as EvaluationSpan from "@/app/api/evaluation/[spanId]/route";
import * as PricingSpan from "@/app/api/pricing/[spanId]/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { autoEvaluate, setEvaluationsForSpanId, getEvaluationsForSpanId } from "@/lib/platform/evaluation";
import { setPricingForSpanId } from "@/lib/platform/pricing";
import { getChatHealth } from "@/lib/platform/chat/health";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const any = (route: unknown) => route as any;

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
}

const post = (path: string, headers: Record<string, string> = {}, body?: string) =>
	new Request(`http://localhost${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, ...(body === undefined ? {} : { body }) });

const ORIGINAL_SECRET = process.env.CRON_JOB_SECRET;

beforeEach(() => {
	jest.clearAllMocks();
	process.env.CRON_JOB_SECRET = "cron-secret";
});
afterAll(() => {
	if (ORIGINAL_SECRET === undefined) delete process.env.CRON_JOB_SECRET;
	else process.env.CRON_JOB_SECRET = ORIGINAL_SECRET;
});

describe("/api/chat/health", () => {
	it("refuses a request without the cron secret and probes nothing", async () => {
		as(["evaluation.run"]);
		const res = await any(ChatHealth.POST)(post("/api/chat/health", { Authorization: "Bearer key-1" }), {});
		expect(res.status).toBe(403);
		expect(getChatHealth).not.toHaveBeenCalled();
	});

	it("refuses a wrong cron secret", async () => {
		const res = await any(ChatHealth.POST)(post("/api/chat/health", { "X-CRON-JOB": "true" }), {});
		expect(res.status).toBe(403);
	});

	it("runs with the cron secret", async () => {
		const res = await any(ChatHealth.POST)(post("/api/chat/health", { "X-CRON-JOB": "cron-secret" }), {});
		expect(res.status).toBe(200);
		expect(getChatHealth).toHaveBeenCalled();
	});
});

describe("/api/evaluation/auto", () => {
	const body = JSON.stringify({ evaluationConfigId: "eval_cfg_1", cronId: "cron_1" });

	it("refuses a signed-in member or API key without the cron secret", async () => {
		as(["evaluation.run", "evaluation.configure"]);
		const res = await any(EvaluationAuto.POST)(post("/api/evaluation/auto", { Authorization: "Bearer key-1" }, body), {});
		expect(res.status).toBe(403);
		expect(autoEvaluate).not.toHaveBeenCalled();
	});

	it("answers malformed JSON with 400", async () => {
		const res = await any(EvaluationAuto.POST)(post("/api/evaluation/auto", { "X-CRON-JOB": "cron-secret" }, "{nope"), {});
		expect(res.status).toBe(400);
		expect(autoEvaluate).not.toHaveBeenCalled();
	});

	it("refuses a body without the config and cron ids", async () => {
		const res = await any(EvaluationAuto.POST)(post("/api/evaluation/auto", { "X-CRON-JOB": "cron-secret" }, JSON.stringify({ evaluationConfigId: 7 })), {});
		expect(res.status).toBe(400);
	});

	it("runs the scheduled evaluation with the cron secret and no session", async () => {
		as(null);
		const res = await any(EvaluationAuto.POST)(post("/api/evaluation/auto", { "X-CRON-JOB": "cron-secret" }, body), {});
		expect(res.status).toBe(200);
		expect(autoEvaluate).toHaveBeenCalledWith({ evaluationConfigId: "eval_cfg_1", cronId: "cron_1" });
	});
});

describe("/api/evaluation/[spanId]", () => {
	const ctx = { params: { spanId: "span_1" } };
	const get = () => new Request("http://localhost/api/evaluation/span_1", { method: "GET" });

	it("refuses an anonymous caller", async () => {
		as(null);
		expect((await any(EvaluationSpan.GET)(get(), ctx)).status).toBe(401);
		expect((await any(EvaluationSpan.POST)(post("/api/evaluation/span_1"), ctx)).status).toBe(401);
		expect(getEvaluationsForSpanId).not.toHaveBeenCalled();
		expect(setEvaluationsForSpanId).not.toHaveBeenCalled();
	});

	it("lets a reader read results but not run an evaluation", async () => {
		as(["evaluation.read"]);
		expect((await any(EvaluationSpan.GET)(get(), ctx)).status).toBe(200);
		const run = await any(EvaluationSpan.POST)(post("/api/evaluation/span_1"), ctx);
		expect(run.status).toBe(403);
		expect(setEvaluationsForSpanId).not.toHaveBeenCalled();
	});

	it("refuses a reader without evaluation access", async () => {
		as(["dashboard.read"]);
		expect((await any(EvaluationSpan.GET)(get(), ctx)).status).toBe(403);
	});

	it("runs an evaluation for a caller with evaluation.run", async () => {
		as(["evaluation.read", "evaluation.run"]);
		const run = await any(EvaluationSpan.POST)(post("/api/evaluation/span_1"), ctx);
		expect(run.status).toBe(200);
		expect(setEvaluationsForSpanId).toHaveBeenCalledWith("span_1", expect.any(Object));
	});
});

describe("/api/pricing/[spanId]", () => {
	const ctx = { params: { spanId: "span_1" } };

	it("refuses an anonymous caller and a caller outside any organisation", async () => {
		as(null);
		expect((await any(PricingSpan.POST)(post("/api/pricing/span_1"), ctx)).status).toBe(401);
		mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_a", roleKey: "none", permissions: new Set() });
		expect((await any(PricingSpan.POST)(post("/api/pricing/span_1"), ctx)).status).toBe(403);
		expect(setPricingForSpanId).not.toHaveBeenCalled();
	});

	it("recalculates for a member with pricing access", async () => {
		as(["pricing.read"]);
		expect((await any(PricingSpan.POST)(post("/api/pricing/span_1"), ctx)).status).toBe(200);
		expect(setPricingForSpanId).toHaveBeenCalledWith("span_1", expect.any(Object));
	});
});
