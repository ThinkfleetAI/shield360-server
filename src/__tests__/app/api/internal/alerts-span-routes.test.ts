/**
 * @jest-environment node
 *
 * SHIELD: span rules — the bundled collector's internal routes. The signal
 * secret is checked in constant time and fails closed; malformed bodies are
 * 400s; a collector is only given, and may only report, the rules of the
 * database configs its own exporter writes to.
 */
const { createAlertsDb } = require("../../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET as rulesGET } from "@/app/api/internal/alerts/span-rules/route";
import { POST as matchesPOST } from "@/app/api/internal/alerts/span-matches/route";
import { resetAlertEmitMemo } from "@/lib/alerts/emit";
import { resetSpanMatchBuckets } from "@/lib/alerts/span-rules/record";
import { isValidSignalRequest, SIGNAL_SECRET_HEADER } from "@/helpers/server/signal-auth";

const SECRET = "s".repeat(40);
const ENV_KEYS = ["SHIELD360_SIGNAL_SECRET", "INIT_DB_HOST", "INIT_DB_DATABASE", "INIT_DB_PORT"] as const;
const saved: Record<string, string | undefined> = {};

let db: any;

function rule(over: Record<string, unknown>) {
	const row = {
		id: "rule_a",
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_bundled",
		name: "Expensive call",
		type: "span_match",
		params: { conditions: [{ field: "cost", op: "gt", values: ["1"] }], groupBy: ["model"] },
		severity: "critical",
		enabled: true,
		channelIds: ["chn_a"],
		cooldownMinutes: 10,
		quietHours: null,
		createdAt: new Date("2026-10-01T00:00:00Z"),
		...over,
	};
	db.alertRule.rows.push(row);
	return row;
}

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	resetAlertEmitMemo();
	resetSpanMatchBuckets();
	for (const key of ENV_KEYS) saved[key] = process.env[key];
	Object.assign(process.env, { SHIELD360_SIGNAL_SECRET: SECRET, INIT_DB_HOST: "clickhouse", INIT_DB_DATABASE: "shield360", INIT_DB_PORT: "8123" });
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "Platform" }, { id: "proj_b", organisationId: "org_b", name: "Customer" });
	// The bundled collector writes to clickhouse:8123/shield360; the customer has its own database.
	db.databaseConfig.rows.push(
		{ id: "cfg_bundled", projectId: "proj_a", host: "clickhouse", port: "8123", database: "shield360" },
		{ id: "cfg_tenant", projectId: "proj_b", host: "clickhouse", port: "8123", database: "shield360_t_proj_b" }
	);
	db.alertChannel.rows.push({ id: "chn_a", organisationId: "org_a", type: "webhook", enabled: true, config: {}, secret: null });
	rule({});
	rule({ id: "rule_b", organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_tenant", name: "Tenant rule", channelIds: [] });
});

afterEach(() => {
	for (const key of ENV_KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
});

const get = (headers: Record<string, string> = { [SIGNAL_SECRET_HEADER]: SECRET }) =>
	rulesGET(new Request("http://localhost/api/internal/alerts/span-rules", { headers }));

const post = (body: string, headers: Record<string, string> = { [SIGNAL_SECRET_HEADER]: SECRET }) =>
	matchesPOST(new Request("http://localhost/api/internal/alerts/span-matches", { method: "POST", body, headers: { "content-type": "application/json", ...headers } }));

const match = (over: Record<string, unknown> = {}) => ({ ruleId: "rule_a", databaseConfigId: "cfg_bundled", group: { model: "gpt-4o" }, count: 3, value: 4.2, traceId: "ab12", ...over });

describe("isValidSignalRequest", () => {
	const req = (value?: string) => ({ headers: { get: (name: string) => (name === SIGNAL_SECRET_HEADER ? value ?? null : null) } });
	it("fails closed without a configured secret, or with one shorter than 32 characters", () => {
		expect(isValidSignalRequest(req(SECRET), {})).toBe(false);
		expect(isValidSignalRequest(req("short"), { SHIELD360_SIGNAL_SECRET: "short" })).toBe(false);
	});
	it("accepts only the exact secret", () => {
		const env = { SHIELD360_SIGNAL_SECRET: SECRET };
		expect(isValidSignalRequest(req(SECRET), env)).toBe(true);
		expect(isValidSignalRequest(req(`${SECRET}x`), env)).toBe(false);
		expect(isValidSignalRequest(req(SECRET.slice(1)), env)).toBe(false);
		expect(isValidSignalRequest(req(""), env)).toBe(false);
		expect(isValidSignalRequest(req(), env)).toBe(false);
	});
});

describe("GET /api/internal/alerts/span-rules", () => {
	it("is 403 without the secret, with a wrong one, or when none is configured", async () => {
		expect((await get({})).status).toBe(403);
		expect((await get({ [SIGNAL_SECRET_HEADER]: "x".repeat(40) })).status).toBe(403);
		delete process.env.SHIELD360_SIGNAL_SECRET;
		expect((await get()).status).toBe(403);
	});

	it("gives the collector only its own database's rules, with an ETag", async () => {
		const res = await get();
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.rules.map((r: any) => r.id)).toEqual(["rule_a"]);
		expect(body.rules[0]).toEqual({
			id: "rule_a",
			databaseConfigId: "cfg_bundled",
			conditions: [{ field: "cost", op: "gt", values: ["1"] }],
			groupBy: ["model"],
		});
		expect(JSON.stringify(body)).not.toContain("org_a");
		const etag = res.headers.get("etag");
		expect(etag).toBe(`"${body.version}"`);
		const again = await get({ [SIGNAL_SECRET_HEADER]: SECRET, "if-none-match": etag! });
		expect(again.status).toBe(304);
	});

	it("skips a stored rule that names a field no longer allowed", async () => {
		db.alertRule.rows[0].params = { conditions: [{ field: "gen_ai.prompt", op: "exists", values: [] }], groupBy: [] };
		const body = await (await get()).json();
		expect(body.rules).toEqual([]);
	});

	it("gives nothing when the bundled collector has no database", async () => {
		delete process.env.INIT_DB_HOST;
		const body = await (await get()).json();
		expect(body.rules).toEqual([]);
	});
});

describe("POST /api/internal/alerts/span-matches", () => {
	it("is 403 with a bad or missing secret, and raises nothing", async () => {
		expect((await post(JSON.stringify({ matches: [match()] }), {})).status).toBe(403);
		expect((await post(JSON.stringify({ matches: [match()] }), { [SIGNAL_SECRET_HEADER]: "y".repeat(40) })).status).toBe(403);
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it("is 400 for malformed JSON", async () => {
		const res = await post("{not json");
		expect(res.status).toBe(400);
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it.each([
		["not an object", "[]"],
		["no matches", "{}"],
		["a bad rule id", JSON.stringify({ matches: [match({ ruleId: "rule a; drop" })] })],
		["a bad count", JSON.stringify({ matches: [match({ count: -1 })] })],
		["a non-numeric value", JSON.stringify({ matches: [match({ value: "lots" })] })],
		["too many group fields", JSON.stringify({ matches: [match({ group: { a: "1", b: "2", c: "3", d: "4" } })] })],
		["too many matches", JSON.stringify({ matches: Array.from({ length: 101 }, () => match()) })],
	])("is 400 for %s", async (_label, body) => {
		expect((await post(body)).status).toBe(400);
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it("raises the rule's alert, routed to the rule's own channels", async () => {
		const res = await post(JSON.stringify({ matches: [match()] }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ accepted: 1, rejected: 0, limited: 0 });
		expect(db.alertEvent.rows).toHaveLength(1);
		const alert = db.alertEvent.rows[0];
		expect(alert).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_bundled", ruleId: "rule_a", kind: "span.match", severity: "critical" });
		expect(alert.title).toContain("Expensive call");
		expect(alert.attributes).toMatchObject({ model: "gpt-4o", matches: 3, value: 4.2 });
		expect(db.alertDelivery.rows.map((d: any) => d.channelId)).toEqual(["chn_a"]);
	});

	it("counts a repeat within the rule's repeat interval on the open alert", async () => {
		await post(JSON.stringify({ matches: [match()] }));
		resetAlertEmitMemo();
		await post(JSON.stringify({ matches: [match({ count: 1 })] }));
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertEvent.rows[0].occurrences).toBe(2);
		expect(db.alertDelivery.rows).toHaveLength(1);
		// Another group is its own alert.
		await post(JSON.stringify({ matches: [match({ group: { model: "o1" } })] }));
		expect(db.alertEvent.rows).toHaveLength(2);
	});

	it("rejects another tenant's rule reported under the collector's own config", async () => {
		const res = await post(JSON.stringify({ matches: [match({ ruleId: "rule_b", databaseConfigId: "cfg_bundled" })] }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ accepted: 0, rejected: 1, limited: 0 });
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it("rejects a match naming a config the bundled collector does not write to", async () => {
		const res = await post(JSON.stringify({ matches: [match({ ruleId: "rule_b", databaseConfigId: "cfg_tenant" })] }));
		expect(await res.json()).toEqual({ accepted: 0, rejected: 1, limited: 0 });
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it("rejects a disabled rule, and a rule whose config moved to another project", async () => {
		db.alertRule.rows[0].enabled = false;
		expect(await (await post(JSON.stringify({ matches: [match()] }))).json()).toEqual({ accepted: 0, rejected: 1, limited: 0 });
		db.alertRule.rows[0].enabled = true;
		db.databaseConfig.rows[0].projectId = "proj_b";
		expect(await (await post(JSON.stringify({ matches: [match()] }))).json()).toEqual({ accepted: 0, rejected: 1, limited: 0 });
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it("keeps only the rule's own group-by fields", async () => {
		await post(JSON.stringify({ matches: [match({ group: { model: "gpt-4o", "user.email": "a@b.example" } })] }));
		expect(db.alertEvent.rows[0].attributes).not.toHaveProperty("user.email");
	});
});
