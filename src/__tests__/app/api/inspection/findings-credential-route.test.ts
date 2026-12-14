/**
 * @jest-environment node
 *
 * SHIELD: credential findings — POST /api/inspection/findings/credential and
 * /api/inspection/findings/credential/reveal.
 *
 * The credential behind a Sensitive data finding is shown only from the
 * credential store, matched by environment, kind and keyed fingerprint (the
 * `[kind:fp_xxxxxxxx]` token in the text, or the value fingerprinted with the
 * environment's key), with "View captured credentials", a reason and the rate
 * limit. Every reveal is audited with the finding and the reason, never the
 * value. Without stored credentials or a match, the answer says which.
 */
process.env.NEXTAUTH_SECRET = "test-only-encryption-secret";

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		dataRetentionPolicy: { findUnique: jest.fn() },
		dataRetentionOverride: { findUnique: jest.fn() },
		capturedCredential: { findFirst: jest.fn(), findMany: jest.fn() },
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/demo/read-only", () => ({ isDemoRequest: jest.fn(async () => false), demoReadOnlyResponse: () => Response.json({ err: "demo" }, { status: 403 }) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async () => "org_a"),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/collector/policy", () => ({ getGuardFingerprintKey: jest.fn(async () => "fingerprint-key-of-cfg_a") }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
const consume = jest.fn(async () => ({ allowed: true }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume }) }));

import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import * as StatusRoute from "@/app/api/inspection/findings/credential/route";
import * as RevealRoute from "@/app/api/inspection/findings/credential/reveal/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { connectorDataCollector } from "@/lib/platform/common";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { FAIL_CLOSED_API_ROUTES } from "@/lib/modules/routes";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { encryptValue } from "@/utils/crypto";
import { fingerprintValue, tokenFor } from "@/lib/platform/retention/sensitive";

const Status = StatusRoute as any;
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

type Row = { id: string; databaseConfigId: string; kind: string; fingerprint: string; value: string; lastSeenAt: Date };
const db = prisma as unknown as {
	databaseConfig: { findUnique: jest.Mock };
	dataRetentionPolicy: { findUnique: jest.Mock };
	dataRetentionOverride: { findUnique: jest.Mock };
	capturedCredential: { findFirst: jest.Mock; findMany: jest.Mock };
};
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
}

const KEY = "fingerprint-key-of-cfg_a";
const SECRET = ["live", "bearer", "value", "9f8e7d6c5b4a"].join("-");
const FP = fingerprintValue(KEY, "token", SECRET);
const TOKEN = tokenFor("token", FP);
const ROW: Row = { id: "clcred0000000000000000001", databaseConfigId: "cfg_a", kind: "token", fingerprint: FP, value: encryptValue("c1:" + SECRET), lastSeenAt: new Date() };
let rows: Row[] = [];

const FIELD = "gen_ai.input.messages";
const SPAN = "0123456789abcdef";
let spanText = "";
let finding: { entity: string; length: number } | null = null;
const hash = (entity: string, value: string) => createHash("sha256").update(`shield360:${entity}:`).update(value).digest("hex").slice(0, 32);

function target(value: string, extra: Record<string, unknown> = {}) {
	const start = spanText.indexOf(value);
	finding = { entity: "credential", length: value.length };
	return { subjectId: SPAN, field: FIELD, start, matchHash: hash("credential", value), ...extra };
}
const REASON = "confirming the leaked key";

const post = (url: string, body: unknown) =>
	new Request(`http://localhost${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const status = async (body: unknown) => {
	const res = (await Status.POST(post("/api/inspection/findings/credential", body), {})) as FullResponse;
	return { status: res.status, body: await res.json() };
};
const reveal = async (body: unknown) => {
	const res = (await Reveal.POST(post("/api/inspection/findings/credential/reveal", body), {})) as FullResponse;
	return { status: res.status, body: await res.json(), headers: res.headers };
};

function storeCredentials(on: boolean) {
	db.dataRetentionPolicy.findUnique.mockResolvedValue({ captureMode: "security_events", storeCredentials: on, credentialRetentionDays: 7 });
}

beforeEach(() => {
	jest.clearAllMocks();
	consume.mockResolvedValue({ allowed: true });
	db.databaseConfig.findUnique.mockResolvedValue({ projectId: "proj_a", project: { organisationId: "org_a" } });
	db.dataRetentionOverride.findUnique.mockResolvedValue(null);
	storeCredentials(true);
	rows = [ROW];
	// The store, scoped by environment and period, matched by kind and fingerprint.
	db.capturedCredential.findMany.mockImplementation(async ({ where }: any) =>
		rows.filter(
			(r) =>
				r.databaseConfigId === where.databaseConfigId &&
				r.lastSeenAt >= where.lastSeenAt.gte &&
				(where.OR
					? where.OR.some((p: { kind: string; fingerprint: string }) => p.kind === r.kind && p.fingerprint === r.fingerprint)
					: r.kind === where.kind && r.fingerprint.startsWith(where.fingerprint.startsWith))
		)
	);
	db.capturedCredential.findFirst.mockImplementation(async ({ where }: any) => rows.find((r) => r.id === where.id && r.databaseConfigId === where.databaseConfigId) ?? null);
	// The finding names a token a guard left where the credential was.
	spanText = `curl -H "Authorization: Bearer" token=${TOKEN} --data x`;
	finding = null;
	mocked(connectorDataCollector).mockImplementation(async ({ query }: { query: string }) => {
		if (query.includes("shield360_inspection_findings")) return { data: finding ? [finding] : [] };
		if (query.includes("otel_traces")) return { data: [{ text: spanText }] };
		return { data: [] };
	});
	as(["*"]);
});

describe("credential finding status", () => {
	it("says the credential is stored, with its token and never its value", async () => {
		const res = await status(target(TOKEN));
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual({ state: "stored", token: TOKEN });
		expect(JSON.stringify(res.body)).not.toContain(SECRET);
	});

	it("says credentials are not kept when the environment does not store them", async () => {
		storeCredentials(false);
		expect((await status(target(TOKEN))).body.data).toEqual({ state: "not_kept" });
		expect(db.capturedCredential.findMany).not.toHaveBeenCalled();
	});

	it("says the value was not captured when no stored credential matches", async () => {
		rows = [];
		expect((await status(target(TOKEN))).body.data).toEqual({ state: "not_captured" });
	});

	it("refuses without View captured credentials, Administrators included", async () => {
		as(role("admin"));
		expect((await status(target(TOKEN))).status).toBe(403);
	});

	it("refuses malformed JSON and a malformed finding with 400", async () => {
		expect((await status("{nope")).status).toBe(400);
		expect((await status({ ...target(TOKEN), subjectId: "x' OR 1=1" })).status).toBe(400);
	});
});

describe("credential finding reveal", () => {
	it("refuses malformed JSON, a bad finding and a missing reason with 400", async () => {
		expect((await reveal("{nope")).status).toBe(400);
		expect((await reveal({ ...target(TOKEN), field: "SpanAttributes", reason: REASON })).status).toBe(400);
		expect((await reveal(target(TOKEN))).status).toBe(400);
		expect((await reveal(target(TOKEN, { reason: "  ok " }))).status).toBe(400);
		expect(mocked(connectorDataCollector)).not.toHaveBeenCalled();
		expect(db.capturedCredential.findFirst).not.toHaveBeenCalled();
	});

	it("refuses anyone without View captured credentials, Administrators included", async () => {
		as(role("admin"));
		const res = await reveal(target(TOKEN, { reason: REASON }));
		expect(res.status).toBe(403);
		expect(db.capturedCredential.findFirst).not.toHaveBeenCalled();
		expect(JSON.stringify(res.body)).not.toContain(SECRET);
	});

	it("shows the stored value matched by its token, uncached, audited and alerted without the value", async () => {
		const res = await reveal(target(TOKEN, { reason: REASON }));
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual({ kind: "token", token: TOKEN, value: SECRET });
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		const event = audits().find((e: any) => e.action === "captured_credential.reveal");
		expect(event?.metadata).toMatchObject({ via: "sensitive_data_finding", subjectId: SPAN, kind: "token", fingerprint: TOKEN, reason: REASON });
		expect(audits().some((e: any) => e.action === "sensitive-data.credential.reveal")).toBe(true);
		expect(JSON.stringify(audits())).not.toContain(SECRET);
		expect(mocked(emitAlertEvent)).toHaveBeenCalledWith(expect.objectContaining({ kind: "sensitive_value.revealed", organisationId: "org_a" }));
		expect(JSON.stringify(mocked(emitAlertEvent).mock.calls)).not.toContain(SECRET);
	});

	it("matches a value still in the text by its keyed fingerprint, but reveals it from the store", async () => {
		spanText = `export API_TOKEN=${SECRET}`;
		const res = await reveal(target(SECRET, { reason: REASON }));
		expect(res.status).toBe(200);
		expect(res.body.data.token).toBe(TOKEN);
		expect(db.capturedCredential.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: ROW.id, databaseConfigId: "cfg_a" }) }));
	});

	it("reveals nothing when credentials are not stored", async () => {
		storeCredentials(false);
		const res = await reveal(target(TOKEN, { reason: REASON }));
		expect(res.status).toBe(409);
		expect(JSON.stringify(res.body)).toMatch(/Store credentials/);
		expect(mocked(emitAlertEvent)).not.toHaveBeenCalled();
	});

	it("reveals nothing when no stored credential matches, including another environment's", async () => {
		rows = [{ ...ROW, databaseConfigId: "cfg_b" }];
		const res = await reveal(target(TOKEN, { reason: REASON }));
		expect(res.status).toBe(404);
		expect(JSON.stringify(res.body)).toMatch(/not captured/);
		expect(audits().some((e: any) => e.action === "captured_credential.reveal")).toBe(false);
	});

	it("refuses findings that are not credentials and text that changed", async () => {
		const body = target(TOKEN, { reason: REASON });
		finding = { entity: "email", length: TOKEN.length };
		expect((await reveal(body)).status).toBe(409);
		finding = { entity: "credential", length: TOKEN.length };
		spanText = spanText.replace(TOKEN, "[token]".padEnd(TOKEN.length, " "));
		expect((await reveal(body)).status).toBe(410);
	});

	it("shares the hourly limit with the Edge capture reveal", async () => {
		consume.mockResolvedValueOnce({ allowed: false });
		expect((await reveal(target(TOKEN, { reason: REASON }))).status).toBe(429);
		expect(consume).toHaveBeenCalledWith("captured-credential-reveal:user_a", 20, 3_600_000);
	});

	it("is fail-closed when modules cannot be read", () => {
		expect(FAIL_CLOSED_API_ROUTES).toContain("/api/inspection/findings/credential/reveal");
	});
});
