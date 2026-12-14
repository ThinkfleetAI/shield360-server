import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: browser monitoring (RUM) — the public browser ingest and the
 * console's browser key and Browser tab routes.
 *
 * Ingest: public key and origin check, CORS (preflight and answer), rate
 * limits, malformed payloads, the body cap, refusal of a secret API key and
 * of any Authorization header, and tenant scoping (the key's environment,
 * whatever the payload claims). Console: permissions, malformed input,
 * another environment's key, revocation and the reads' tenant.
 */

type Row = Record<string, any>;
const db = { keys: [] as Row[] };
const matches = (row: Row, where: Row) => Object.entries(where).every(([k, v]) => (v === null ? row[k] === null || row[k] === undefined : row[k] === v));
const pick = (row: Row, select?: Row) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row);
const fakeDb = {
	browserKey: {
		findUnique: async ({ where, select }: Row) => {
			const row = db.keys.find((k) => matches(k, where));
			return row ? pick(row, select) : null;
		},
		findUniqueOrThrow: async ({ where, select }: Row) => pick(db.keys.find((k) => matches(k, where))!, select),
		findFirst: async ({ where, select }: Row) => {
			const row = db.keys.find((k) => matches(k, where));
			return row ? pick(row, select) : null;
		},
		findMany: async ({ where, select }: Row) => db.keys.filter((k) => matches(k, where)).map((k) => pick(k, select)),
		count: async ({ where }: Row) => db.keys.filter((k) => matches(k, where)).length,
		create: async ({ data, select }: Row) => {
			const row = { id: `key${String(db.keys.length).padStart(22, "0")}`, createdAt: new Date(), revokedAt: null, lastUsedAt: null, ...data };
			db.keys.push(row);
			return pick(row, select);
		},
		update: async ({ where, data, select }: Row) => {
			const row = db.keys.find((k) => k.id === where.id)!;
			Object.assign(row, data);
			return pick(row, select);
		},
	},
	databaseConfig: { findUnique: async ({ where }: Row) => ({ projectId: `project_${where.id}`, project: { organisationId: "org_a" } }) },
	user: { findUnique: async () => ({ email: "admin@example.com" }) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fakeDb;
	},
}));

const ingested: { databaseConfigId: string; request: Row }[] = [];
jest.mock("@/lib/platform/otlp/write", () => ({
	ingestOtlp: jest.fn(async (args: Row) => {
		const request = JSON.parse(Buffer.from(args.bytes).toString("utf8"));
		await args.narrow?.(request);
		ingested.push({ databaseConfigId: args.databaseConfigId, request });
		return { ok: true, format: "json", accepted: 1, rejected: 0, byTable: {} };
	}),
	otlpResponse: (_signal: string, outcome: Row, _m: Row, refused?: Row | null) => Response.json({ partialSuccess: refused ?? {} }, { status: outcome.ok ? 200 : 400 }),
}));
// SHIELD: web analytics — what the ingest hands the page view writer.
const analyticsWrites: { databaseConfigId: string; rows: Row }[] = [];
jest.mock("@/lib/platform/web-analytics/write", () => ({
	writeWebAnalytics: jest.fn(async (databaseConfigId: string, rows: Row) => {
		analyticsWrites.push({ databaseConfigId, rows });
	}),
}));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdInternal: jest.fn(async ({ id }: Row) => (id === "cfg_gone" ? null : { id, projectId: `project_${id}` })) }));
const fairUse = { denial: null as Row | null };
jest.mock("@/lib/billing/fair-use", () => ({
	checkTelemetryIngest: jest.fn(async () => fairUse.denial),
	fairUseResponse: () => Response.json({ err: "over" }, { status: 429, headers: { "Retry-After": "60" } }),
}));
const reads: { sql: string; tenantId?: string; params: Row }[] = [];
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "tenant_db.otel_traces", where: "1 = 1" })),
	queryScopedTracesSql: jest.fn(async (sql: string, _scope: unknown, tenantId: string, options: Row) => {
		reads.push({ sql, tenantId, params: options.query_params });
		return { data: [] };
	}),
}));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({ ...jest.requireActual("@/lib/audit/record"), resolveActor: jest.fn(async () => ({})), writeAuditEvent: jest.fn(async () => undefined), organisationOfConfig: jest.fn(async () => "org_a") }));
const tenant = { id: "cfg_a" };
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, tenant.id]) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Ingest from "@/app/api/browser-ingest/v1/[signal]/route";
import * as Keys from "@/app/api/browser-keys/route";
import * as Key from "@/app/api/browser-keys/[id]/route";
import * as Overview from "@/app/api/telemetry/browser/route";
import * as Errors from "@/app/api/telemetry/browser/errors/route";
import * as Page from "@/app/api/telemetry/browser/page/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { newBrowserKey } from "@/lib/platform/browser-rum/keys";
import { MAX_BROWSER_BODY_BYTES } from "@/lib/platform/browser-rum/ingest";
import { forgetKey } from "@/lib/platform/browser-rum/store";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";
import { currentPrincipal } from "@/lib/rbac/permissions";

const ORIGIN = "https://shop.example.com";
const NOW_NS = () => `${Date.now()}000000`;

function addKey(patch: Row = {}) {
	const row = { id: `key${String(db.keys.length).padStart(22, "0")}`, databaseConfigId: "cfg_a", name: "Shop", publicKey: newBrowserKey(), origins: [ORIGIN], queryParams: [], createdAt: new Date(), revokedAt: null, lastUsedAt: null, ...patch };
	db.keys.push(row);
	return row;
}

const spanBody = (resource: Row[] = [{ key: "service.name", value: { stringValue: "shop-web" } }]) =>
	JSON.stringify({
		resourceSpans: [
			{
				resource: { attributes: resource },
				scopeSpans: [{ spans: [{ traceId: "a".repeat(32), spanId: "b".repeat(16), name: "browser.page_load", kind: 1, startTimeUnixNano: NOW_NS(), endTimeUnixNano: NOW_NS(), attributes: [{ key: "url.full", value: { stringValue: `${ORIGIN}/orders/12?token=SECRET` } }] }] }],
			},
		],
	});

function post(key: string | null, body: BodyInit = spanBody(), headers: Record<string, string> = {}, signal = "traces") {
	const query = key === null ? "" : `?key=${encodeURIComponent(key)}`;
	return new Request(`https://app.shield360.test/api/browser-ingest/v1/${signal}${query}`, { method: "POST", headers: { origin: ORIGIN, "content-type": "text/plain;charset=UTF-8", "x-forwarded-for": "203.0.113.7", ...headers }, body });
}
const ctx = (signal = "traces") => ({ params: { signal } });
const send = (req: Request, signal = "traces") => Ingest.POST(req, routeContext(ctx(signal)));

beforeEach(() => {
	db.keys = [];
	ingested.length = 0;
	reads.length = 0;
	fairUse.denial = null;
	tenant.id = "cfg_a";
	forgetKey();
	setLimiter(new MemoryLimiter());
	delete process.env.SHIELD360_INGEST_BROWSER_PER_KEY_PER_MINUTE;
	delete process.env.SHIELD360_INGEST_BROWSER_PER_ADDRESS_PER_MINUTE;
});

describe("browser ingest", () => {
	it("accepts an allowed origin with CORS for that origin only, into the key's environment", async () => {
		const key = addKey();
		const res = await send(post(key.publicKey));
		expect(res.status).toBe(200);
		expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
		expect(res.headers.get("access-control-allow-credentials")).toBeNull();
		expect(res.headers.get("vary")).toBe("Origin");
		expect(ingested).toHaveLength(1);
		expect(ingested[0].databaseConfigId).toBe("cfg_a");
		const stored = JSON.stringify(ingested[0].request);
		expect(stored).not.toContain("SECRET");
		expect(stored).toContain(`${ORIGIN}/orders/:id`);
	});

	it("answers a preflight only for an allowed origin and a live key", async () => {
		const key = addKey();
		const ok = await Ingest.OPTIONS(new Request(`https://app.shield360.test/api/browser-ingest/v1/traces?key=${key.publicKey}`, { method: "OPTIONS", headers: { origin: ORIGIN } }), routeContext(ctx()));
		expect(ok.status).toBe(204);
		expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
		expect(ok.headers.get("access-control-allow-methods")).toContain("POST");
		const bad = await Ingest.OPTIONS(new Request(`https://app.shield360.test/api/browser-ingest/v1/traces?key=${key.publicKey}`, { method: "OPTIONS", headers: { origin: "https://evil.example.net" } }), routeContext(ctx()));
		expect(bad.status).toBe(403);
		expect(bad.headers.get("access-control-allow-origin")).toBeNull();
	});

	it("refuses an origin not on the key's list, and a request with no origin", async () => {
		const key = addKey();
		const evil = await send(post(key.publicKey, spanBody(), { origin: "https://shop.example.com.evil.io" }));
		expect(evil.status).toBe(403);
		expect(evil.headers.get("access-control-allow-origin")).toBeNull();
		const req = new Request(`https://app.shield360.test/api/browser-ingest/v1/traces?key=${key.publicKey}`, { method: "POST", body: spanBody() });
		expect((await send(req)).status).toBe(403);
		expect(ingested).toHaveLength(0);
	});

	it("refuses a missing, malformed, unknown or revoked key", async () => {
		expect((await send(post(null))).status).toBe(401);
		expect((await send(post("s360_web_short"))).status).toBe(401);
		expect((await send(post(newBrowserKey()))).status).toBe(401);
		const revoked = addKey({ revokedAt: new Date() });
		const res = await send(post(revoked.publicKey));
		expect(res.status).toBe(401);
		expect((await res.json()).error).toBe("unknown_key");
		expect(ingested).toHaveLength(0);
	});

	it("never accepts the secret API key from a browser, in the query or a header", async () => {
		addKey();
		const inQuery = await send(post("shield360-0123456789abcdef0123456789abcdef"));
		expect(inQuery.status).toBe(401);
		expect((await inQuery.json()).error).toBe("secret_key_refused");
		const key = addKey();
		const inHeader = await send(post(key.publicKey, spanBody(), { authorization: "Bearer shield360-0123456789abcdef0123456789abcdef" }));
		expect(inHeader.status).toBe(401);
		expect((await inHeader.json()).error).toBe("secret_key_refused");
		const otherAuth = await send(post(key.publicKey, spanBody(), { authorization: "Bearer something" }));
		expect(otherAuth.status).toBe(401);
		expect((await otherAuth.json()).error).toBe("authorization_not_accepted");
		expect(ingested).toHaveLength(0);
	});

	it("answers 400 for a malformed payload and an unknown signal 404", async () => {
		const key = addKey();
		for (const body of ["{nope", "[]", JSON.stringify({ resourceSpans: {} }), JSON.stringify({ resourceLogs: [] }), ""]) {
			const res = await send(post(key.publicKey, body));
			expect(res.status).toBe(400);
			expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
		}
		expect((await send(post(key.publicKey), "metrics")).status).toBe(404);
		expect((await send(post(key.publicKey, spanBody(), { "content-encoding": "gzip" }))).status).toBe(400);
		expect(ingested).toHaveLength(0);
	});

	it("refuses a body past the cap", async () => {
		const key = addKey();
		const res = await send(post(key.publicKey, "x".repeat(MAX_BROWSER_BODY_BYTES + 1)));
		expect(res.status).toBe(413);
	});

	it("rate limits per key and per address", async () => {
		process.env.SHIELD360_INGEST_BROWSER_PER_KEY_PER_MINUTE = "2";
		const key = addKey();
		expect((await send(post(key.publicKey, spanBody(), { "x-forwarded-for": "203.0.113.1" }))).status).toBe(200);
		expect((await send(post(key.publicKey, spanBody(), { "x-forwarded-for": "203.0.113.2" }))).status).toBe(200);
		const limited = await send(post(key.publicKey, spanBody(), { "x-forwarded-for": "203.0.113.3" }));
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);

		process.env.SHIELD360_INGEST_BROWSER_PER_KEY_PER_MINUTE = "1000";
		process.env.SHIELD360_INGEST_BROWSER_PER_ADDRESS_PER_MINUTE = "1";
		setLimiter(new MemoryLimiter());
		expect((await send(post(key.publicKey))).status).toBe(200);
		expect((await send(post(key.publicKey))).status).toBe(429);
	});

	it("scopes to the key's environment whatever the payload claims", async () => {
		const a = addKey({ databaseConfigId: "cfg_a" });
		const b = addKey({ databaseConfigId: "cfg_b", origins: ["https://other.example.com"] });
		const forged = spanBody([
			{ key: "service.name", value: { stringValue: "shop-web" } },
			{ key: "shield360.browser_key_id", value: { stringValue: b.id } },
			{ key: "shield360.tenant", value: { stringValue: "cfg_b" } },
		]);
		expect((await send(post(a.publicKey, forged))).status).toBe(200);
		expect(ingested[0].databaseConfigId).toBe("cfg_a");
		const resource = JSON.stringify(ingested[0].request.resourceSpans[0].resource);
		expect(resource).toContain(a.id);
		expect(resource).not.toContain(b.id);
		expect(resource).not.toContain("cfg_b");
		// b's key does not work from a's site.
		expect((await send(post(b.publicKey))).status).toBe(403);
	});

	it("refuses a key whose environment is gone, and honours the fair-use ceiling", async () => {
		const gone = addKey({ databaseConfigId: "cfg_gone" });
		expect((await send(post(gone.publicKey))).status).toBe(403);
		const key = addKey();
		fairUse.denial = { allowance: "telemetry_spans" };
		const res = await send(post(key.publicKey));
		expect(res.status).toBe(429);
		expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
	});

	it("tells the sender how many records were not kept", async () => {
		const key = addKey();
		const body = JSON.stringify({ resourceLogs: [{ resource: { attributes: [] }, scopeLogs: [{ logRecords: [{ timeUnixNano: NOW_NS(), eventName: "browser.replay" }, { timeUnixNano: NOW_NS(), eventName: "anything" }] }] }] });
		const res = await send(post(key.publicKey, body, {}, "logs"), "logs");
		expect(res.status).toBe(200);
		expect((await res.json()).partialSuccess.rejected).toBe(2);
	});
});

describe("browser keys (console)", () => {
	const READ = "api_key.read";
	const CREATE = "api_key.create";
	const DELETE = "api_key.delete";
	const as = (permissions: string[]) => (currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
	const req = (path: string, method = "GET", body?: unknown, raw = false) =>
		new Request(`https://app.shield360.test${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : raw ? (body as string) : JSON.stringify(body) });
	const idCtx = (id: string) => ({ params: { id } });
	const input = { name: "Shop", origins: ["https://Shop.Example.com/", "https://*.example.org"], queryParams: ["page"] };

	beforeEach(() => as([READ, CREATE, DELETE, "observability.read"]));

	it("creates a key for the caller's environment and audits it", async () => {
		const res = await (Keys.POST as any)(req("/api/browser-keys", "POST", input), {});
		expect(res.status).toBe(201);
		const { data } = await res.json();
		expect(data.publicKey).toMatch(/^s360_web_[A-Za-z0-9_-]{32}$/);
		expect(data.origins).toEqual(["https://*.example.org", "https://shop.example.com"]);
		expect(db.keys[0]).toMatchObject({ databaseConfigId: "cfg_a", createdByUserId: "user_a" });
		expect(writeAuditEvent).toHaveBeenCalled();
		const list = await (await (Keys.GET as any)(req("/api/browser-keys"), {})).json();
		expect(list.data.keys).toHaveLength(1);
		expect(list.data.canManage).toBe(true);
	});

	it("refuses malformed input", async () => {
		expect((await (Keys.POST as any)(req("/api/browser-keys", "POST", "{nope", true), {})).status).toBe(400);
		for (const body of [[], { name: "x" }, { name: "x", origins: [] }, { name: "x", origins: ["http://shop.example.com"] }, { name: "x", origins: ["https://a.com"], queryParams: ["bad name"] }, { name: "", origins: ["https://a.com"] }]) {
			expect((await (Keys.POST as any)(req("/api/browser-keys", "POST", body), {})).status).toBe(400);
		}
		expect(db.keys).toHaveLength(0);
	});

	it("needs the API key permissions", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(null);
		expect((await (Keys.GET as any)(req("/api/browser-keys"), {})).status).toBe(401);
		as([READ]);
		const row = addKey();
		expect((await (Keys.POST as any)(req("/api/browser-keys", "POST", input), {})).status).toBe(403);
		expect((await (Key.PUT as any)(req(`/api/browser-keys/${row.id}`, "PUT", input), idCtx(row.id))).status).toBe(403);
		expect((await (Key.DELETE as any)(req(`/api/browser-keys/${row.id}`, "DELETE"), idCtx(row.id))).status).toBe(403);
		const list = await (await (Keys.GET as any)(req("/api/browser-keys"), {})).json();
		expect(list.data.canManage).toBe(false);
	});

	it("treats another environment's key as not found", async () => {
		const other = addKey({ databaseConfigId: "cfg_b" });
		expect((await (Key.PUT as any)(req(`/api/browser-keys/${other.id}`, "PUT", input), idCtx(other.id))).status).toBe(404);
		expect((await (Key.DELETE as any)(req(`/api/browser-keys/${other.id}`, "DELETE"), idCtx(other.id))).status).toBe(404);
		expect((await (Key.DELETE as any)(req("/api/browser-keys/NOT-AN-ID", "DELETE"), idCtx("NOT-AN-ID"))).status).toBe(404);
		expect(other.revokedAt).toBeNull();
		const list = await (await (Keys.GET as any)(req("/api/browser-keys"), {})).json();
		expect(list.data.keys).toHaveLength(0);
	});

	it("changes the origins, and a revoked key is refused by the ingest at once", async () => {
		const row = addKey();
		expect((await send(post(row.publicKey))).status).toBe(200);
		const changed = await (Key.PUT as any)(req(`/api/browser-keys/${row.id}`, "PUT", { name: "Shop", origins: ["https://new.example.com"] }), idCtx(row.id));
		expect(changed.status).toBe(200);
		expect((await send(post(row.publicKey))).status).toBe(403);
		const revoked = await (Key.DELETE as any)(req(`/api/browser-keys/${row.id}`, "DELETE"), idCtx(row.id));
		expect(revoked.status).toBe(200);
		expect((await revoked.json()).data.revokedAt).toBeTruthy();
		expect((await send(post(row.publicKey, spanBody(), { origin: "https://new.example.com" }))).status).toBe(401);
		expect((await (Key.PUT as any)(req(`/api/browser-keys/${row.id}`, "PUT", input), idCtx(row.id))).status).toBe(404);
	});
});

describe("Browser tab reads", () => {
	beforeEach(() => (currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(["observability.read"]) }));
	const req = (path: string) => new Request(`https://app.shield360.test${path}`);

	it("reads the caller's environment only, browser rows only", async () => {
		tenant.id = "cfg_z";
		const res = await (Overview.GET as any)(req("/api/telemetry/browser?range=6h&service=shop-web"), {});
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toMatchObject({ range: "6h", pageViews: 0, errors: 0, pages: [] });
		expect(reads.length).toBeGreaterThan(0);
		for (const r of reads) {
			expect(r.tenantId).toBe("cfg_z");
			expect(r.sql).toContain("shield360.source");
			expect(r.sql).toMatch(/tenant_db\.otel_(traces|logs)/);
		}
		expect((await (Errors.GET as any)(req("/api/telemetry/browser/errors?range=1h"), {})).status).toBe(200);
		expect((await (Page.GET as any)(req("/api/telemetry/browser/page?path=/orders/:id"), {})).status).toBe(200);
	});

	it("refuses bad parameters and callers without observability.read", async () => {
		expect((await (Overview.GET as any)(req("/api/telemetry/browser?range=1y"), {})).status).toBe(400);
		expect((await (Overview.GET as any)(req("/api/telemetry/browser?service=%27%20OR%201"), {})).status).toBe(400);
		expect((await (Page.GET as any)(req("/api/telemetry/browser/page"), {})).status).toBe(400);
		expect((await (Page.GET as any)(req("/api/telemetry/browser/page?path=nope"), {})).status).toBe(400);
		(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u", organisationId: "org_a", roleKey: "custom", permissions: new Set([]) });
		expect((await (Overview.GET as any)(req("/api/telemetry/browser"), {})).status).toBe(403);
	});
});

describe("web analytics from the browser ingest", () => {
	const VISITOR = "3f2b8c1e-9d4a-4f6b-8e2a-1c3d5e7f9a0b";
	const pageView = (attributes: Row[]) =>
		JSON.stringify({
			resourceSpans: [
				{
					resource: { attributes: [{ key: "service.name", value: { stringValue: "shop-web" } }] },
					scopeSpans: [
						{
							spans: [
								{
									traceId: "a".repeat(32),
									spanId: "b".repeat(16),
									name: "browser.page_view",
									kind: 1,
									startTimeUnixNano: NOW_NS(),
									endTimeUnixNano: NOW_NS(),
									attributes: [
										{ key: "session.id", value: { stringValue: "f".repeat(32) } },
										{ key: "browser.page_view.id", value: { stringValue: "c".repeat(16) } },
										{ key: "browser.page.path", value: { stringValue: "/pricing" } },
										{ key: "browser.engagement.time_ms", value: { intValue: "12000" } },
										...attributes,
									],
								},
							],
						},
					],
				},
			],
		});

	beforeEach(() => {
		analyticsWrites.length = 0;
	});

	it("writes page views and links into the key's environment, with the network and no consented ids without consent", async () => {
		const key = addKey();
		const res = await send(post(key.publicKey, pageView([{ key: "visitor.id", value: { stringValue: VISITOR } }])));
		expect(res.status).toBe(200);
		expect(analyticsWrites).toHaveLength(1);
		const [write] = analyticsWrites;
		expect(write.databaseConfigId).toBe("cfg_a");
		expect(write.rows.views[0]).toMatchObject({ database_config_id: "cfg_a", project_id: "project_cfg_a", record: "view", engaged_ms: 12000, visitor_id: null, client_ip: "", client_network: "203.0.113.0/24" });
		expect(write.rows.links.map((l: Row) => l.confidence)).toEqual(["low", "low"]);
	});

	it("keeps the visitor id with consent", async () => {
		const key = addKey();
		await send(post(key.publicKey, pageView([{ key: "consent.analytics", value: { boolValue: true } }, { key: "visitor.id", value: { stringValue: VISITOR } }])));
		expect(analyticsWrites[0].rows.views[0].visitor_id).toBe(VISITOR);
	});

	it("writes nothing for an export without page spans", async () => {
		const key = addKey();
		expect((await send(post(key.publicKey))).status).toBe(200);
		expect(analyticsWrites).toHaveLength(0);
	});
});
