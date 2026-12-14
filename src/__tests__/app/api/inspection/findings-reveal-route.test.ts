/**
 * @jest-environment node
 *
 * SHIELD: sensitive-value reveal — POST /api/inspection/findings/reveal.
 *
 * The value behind a finding is shown only when every layer agrees: the
 * person's role (compliance.reveal; compliance.reveal.secrets for card
 * numbers), the plan on the hosted SaaS (sensitive_value_reveal,
 * secret_value_reveal — self-hosted has no provider, so roles alone decide),
 * the organization keeping that kind (Data retention), a reason, a rate
 * limit, and a span that still holds a value matching the finding's hash.
 * Every attempt is audited with the reason, never the value.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		dataRetentionPolicy: { findUnique: jest.fn() },
		dataRetentionOverride: { findUnique: jest.fn() },
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/entitlements", () => ({ entitled: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/demo/read-only", () => ({
	isDemoRequest: jest.fn(async () => false),
	demoReadOnlyResponse: () => Response.json({ err: "demo" }, { status: 403 }),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async () => "org_a"),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
const consume = jest.fn(async () => ({ allowed: true }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume }) }));

import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import * as RevealRoute from "@/app/api/inspection/findings/reveal/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { entitled } from "@/lib/rbac/entitlements";
import { writeAuditEvent } from "@/lib/audit/record";
import { connectorDataCollector } from "@/lib/platform/common";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isDemoRequest } from "@/lib/demo/read-only";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { FAIL_CLOSED_API_ROUTES, moduleForApiPath } from "@/lib/modules/routes";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

const Reveal = RevealRoute as any;

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const db = prisma as unknown as {
	databaseConfig: { findUnique: jest.Mock };
	dataRetentionPolicy: { findUnique: jest.Mock };
	dataRetentionOverride: { findUnique: jest.Mock };
};
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
}

const EMAIL = "jo.home@personal-mail.example";
// A Luhn-valid test card number, built so no tool reads it as a real one.
const CARD = "4111" + "1111".repeat(3);
const hash = (entity: string, value: string) => createHash("sha256").update(`shield360:${entity}:`).update(value).digest("hex").slice(0, 32);

const FIELD = "gen_ai.input.messages";
const SPAN = "0123456789abcdef";
let spanText = "";
let finding: { entity: string; length: number } | null = null;

function target(value: string, entity: string, extra: Record<string, unknown> = {}) {
	const start = spanText.indexOf(value);
	finding = { entity, length: value.length };
	return { subjectId: SPAN, field: FIELD, start, matchHash: hash(entity, value), reason: "Customer asked us to confirm", ...extra };
}

const post = (body: unknown) =>
	new Request("http://localhost/api/inspection/findings/reveal", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});

function keep(kinds: string[], maskPii = true) {
	db.dataRetentionPolicy.findUnique.mockResolvedValue({ maskPii, keepKinds: kinds });
}

beforeEach(() => {
	jest.clearAllMocks();
	consume.mockResolvedValue({ allowed: true });
	mocked(entitled).mockResolvedValue(null);
	mocked(isDemoRequest).mockResolvedValue(false);
	mocked(refuseWhenReadOnly).mockResolvedValue(null);
	db.databaseConfig.findUnique.mockResolvedValue({ projectId: "proj_a", project: { organisationId: "org_a" } });
	db.dataRetentionOverride.findUnique.mockResolvedValue(null);
	keep(["email", "payment_card"]);
	spanText = `please mail ${EMAIL} and charge ${CARD} today`;
	mocked(connectorDataCollector).mockImplementation(async ({ query }: { query: string }) => {
		if (query.includes("shield360_inspection_findings")) return { data: finding ? [finding] : [] };
		if (query.includes("otel_traces")) return { data: [{ text: spanText }] };
		return { data: [] };
	});
	as(role("owner"));
});

describe("reveal", () => {
	it("returns the kept value, audits the reason without it and raises an alert", async () => {
		const res = await Reveal.POST(post(target(EMAIL, "email")));
		expect(res.status).toBe(200);
		expect((await res.json()).data).toEqual({ kind: "email", value: EMAIL });
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		const recorded = JSON.stringify(audits());
		expect(recorded).toContain("sensitive-data.value.reveal");
		expect(recorded).toContain("Customer asked us to confirm");
		expect(recorded).not.toContain(EMAIL);
		expect(mocked(emitAlertEvent)).toHaveBeenCalledWith(expect.objectContaining({ kind: "sensitive_value.revealed", organisationId: "org_a" }));
		expect(JSON.stringify(mocked(emitAlertEvent).mock.calls)).not.toContain(EMAIL);
	});

	it("refuses malformed JSON, a bad target and a missing reason", async () => {
		expect((await Reveal.POST(post("{not json"))).status).toBe(400);
		expect((await Reveal.POST(post({ ...target(EMAIL, "email"), field: "SpanAttributes" }))).status).toBe(400);
		expect((await Reveal.POST(post({ ...target(EMAIL, "email"), subjectId: "x' OR 1=1" }))).status).toBe(400);
		expect((await Reveal.POST(post(target(EMAIL, "email", { reason: "  " })))).status).toBe(400);
		expect(mocked(connectorDataCollector)).not.toHaveBeenCalled();
	});

	it("needs Reveal sensitive values in the role", async () => {
		as(role("viewer"));
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(403);
		as(role("security"));
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(403);
	});

	it("lets a custom Security analyst role with the reveal key reveal personal data", async () => {
		as([...role("security"), "compliance.reveal"]);
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(200);
	});

	it("keeps card numbers to roles with Reveal card numbers — administrators included", async () => {
		as(role("admin"));
		const refused = await Reveal.POST(post(target(CARD, "payment_card")));
		expect(refused.status).toBe(403);
		as([...role("compliance"), "compliance.reveal.secrets"]);
		const allowed = await Reveal.POST(post(target(CARD, "payment_card")));
		expect(allowed.status).toBe(200);
		expect((await allowed.json()).data.value).toBe(CARD);
	});

	it("on the hosted SaaS, refuses with 402 when the plan leaves the feature out", async () => {
		mocked(entitled).mockImplementation(async (feature: string) => (feature === "sensitive_value_reveal" ? Response.json({ err: "plan" }, { status: 402 }) : null));
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(402);
		mocked(entitled).mockImplementation(async (feature: string) => (feature === "secret_value_reveal" ? Response.json({ err: "plan" }, { status: 402 }) : null));
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(200);
		expect((await Reveal.POST(post(target(CARD, "payment_card")))).status).toBe(402);
	});

	it("self-hosted (no plan provider): the role alone decides, and the route is the Security module's, fail-closed", async () => {
		mocked(entitled).mockResolvedValue(null);
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(200);
		expect(moduleForApiPath("/api/inspection/findings/reveal")).toBe("security");
		expect(FAIL_CLOSED_API_ROUTES).toContain("/api/inspection/findings/reveal");
	});

	it("reveals nothing for a kind the organization masks, or after it is turned off", async () => {
		keep([]);
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(409);
		keep(["email"]);
		db.dataRetentionOverride.findUnique.mockResolvedValue({ maskPii: true });
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(409);
	});

	it("reveals nothing when the span no longer holds a matching value", async () => {
		const body = target(EMAIL, "email");
		spanText = spanText.replace(EMAIL, "[email:fp_01234567]");
		expect((await Reveal.POST(post(body))).status).toBe(410);
	});

	it("refuses a finding that is not this project's", async () => {
		const body = target(EMAIL, "email");
		finding = null;
		expect((await Reveal.POST(post(body))).status).toBe(404);
	});

	it("refuses kinds that are never revealed", async () => {
		const body = target(EMAIL, "email");
		finding = { entity: "api_key", length: EMAIL.length };
		expect((await Reveal.POST(post(body))).status).toBe(409);
	});

	it("limits reveals per person", async () => {
		consume.mockResolvedValue({ allowed: false });
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(429);
	});

	it("refuses in the demo and in an organization being closed", async () => {
		mocked(isDemoRequest).mockResolvedValue(true);
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(403);
		mocked(isDemoRequest).mockResolvedValue(false);
		mocked(refuseWhenReadOnly).mockResolvedValue(Response.json({ err: "closing" }, { status: 403 }));
		expect((await Reveal.POST(post(target(EMAIL, "email")))).status).toBe(403);
		expect(mocked(connectorDataCollector)).not.toHaveBeenCalled();
	});
});
