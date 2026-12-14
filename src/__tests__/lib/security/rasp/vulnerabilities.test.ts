/**
 * @jest-environment node
 *
 * SHIELD: passive IAST — what ingest accepts from a vulnerability report (a
 * location, never a value; the fingerprint must be the contract's hash), the
 * read query (tenant predicate, bound app), the status input, the folded
 * finding, and the `iast` switch in settings and the signed config.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { raspVulnerabilityStatus: { findMany: jest.fn() } } }));

import { readFileSync } from "fs";
import { join } from "path";
import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { raspConfigBody } from "@/lib/security/rasp/config";
import { parseRaspSettingsInput, settingsOfRow } from "@/lib/security/rasp/settings";
import { defaultRaspSettings } from "@/lib/security/rasp/types";
import {
	checkRaspVulnerability,
	listRaspVulnerabilities,
	parseVulnStatusInput,
	parseVulnWindow,
	raspVulnFingerprint,
	raspVulnQuery,
	toVulnerability,
} from "@/lib/security/rasp/vulnerabilities";
import { RASP_VULN_RULES } from "@/lib/security/rasp/vulnerability-types";

const corpus: { fingerprints: Record<string, string>[]; cases: { expect: { rule: string | null } }[] } = JSON.parse(readFileSync(join(__dirname, "../../../../../../../sdk/rasp/testdata/iast.json"), "utf8"));
const FP = raspVulnFingerprint("/api/orders/:id", "pg.query", "query.email", "vuln.sql_concat");
const report = (attrs: Record<string, unknown> = {}) => ({
	"shield360.rasp.kind": "vulnerability",
	"shield360.rasp.event_id": "a".repeat(32),
	"shield360.rasp.rule": "vuln.sql_concat",
	"shield360.rasp.sink": "pg.query",
	"shield360.rasp.source": "request",
	"shield360.rasp.input_key": "query.email",
	"shield360.rasp.route": "/api/orders/:id",
	"shield360.rasp.method": "get",
	"shield360.rasp.framework": "express",
	"shield360.rasp.language": "node",
	"shield360.rasp.config_version": "local",
	"shield360.rasp.vuln.fingerprint": FP,
	"shield360.rasp.vuln.position": "string",
	"shield360.rasp.vuln.location": "src/routes/orders.ts:42",
	"shield360.rasp.count": "3",
	...attrs,
});
const resource = { "service.name": "orders-api" };

describe("the fingerprint", () => {
	it.each(corpus.fingerprints.map((f) => [f.fingerprint, f] as [string, Record<string, string>]))("matches the contract's vector %s", (_fp, f) => {
		expect(raspVulnFingerprint(f.route, f.sink, f.input_key, f.rule)).toBe(f.fingerprint);
	});

	it("knows every rule the corpus uses", () => {
		const rules = new Set(corpus.cases.map((c) => c.expect.rule).filter(Boolean));
		expect([...rules].sort()).toEqual([...RASP_VULN_RULES].sort());
	});
});

describe("checkRaspVulnerability", () => {
	it("keeps a well-formed report, named for the resource's app", () => {
		const out = checkRaspVulnerability(report(), resource);
		expect(out).toEqual({
			ok: true,
			attrs: expect.objectContaining({
				"shield360.rasp.app": "orders-api",
				"shield360.rasp.rule": "vuln.sql_concat",
				"shield360.rasp.method": "GET",
				"shield360.rasp.vuln.fingerprint": FP,
				"shield360.rasp.vuln.location": "src/routes/orders.ts:42",
				"shield360.rasp.count": 3,
			}),
		});
	});

	it.each([
		["no kind", { "shield360.rasp.kind": "" }, "kind"],
		["an attack rule", { "shield360.rasp.rule": "sqli.userinput" }, "rule"],
		["a value in the input key", { "shield360.rasp.input_key": "alice@example.com" }, "input_key"],
		["no input key", { "shield360.rasp.input_key": "" }, "input_key"],
		["a route that is not a template", { "shield360.rasp.route": "orders?id=1 OR 1=1" }, "route"],
		["model output", { "shield360.rasp.source": "model_output" }, "source"],
		["an unknown position", { "shield360.rasp.vuln.position": "anywhere" }, "position"],
		["a location with spaces", { "shield360.rasp.vuln.location": "src/a b.ts:1" }, "location"],
		["a location without a line", { "shield360.rasp.vuln.location": "src/a.ts" }, "location"],
		["another finding's fingerprint", { "shield360.rasp.input_key": "query.id" }, "fingerprint"],
		["a malformed fingerprint", { "shield360.rasp.vuln.fingerprint": "xyz" }, "fingerprint"],
		["a bad event id", { "shield360.rasp.event_id": "1" }, "event_id"],
		["an unknown language", { "shield360.rasp.language": "cobol" }, "language"],
	])("refuses %s", (_label, attrs, reason) => {
		expect(checkRaspVulnerability(report(attrs), resource)).toEqual({ ok: false, reason });
	});

	it("caps the count and drops nothing it does not know into the row", () => {
		const out = checkRaspVulnerability(report({ "shield360.rasp.count": "9999999", "shield360.rasp.snippet": "secret" }), resource);
		expect(out.ok && out.attrs["shield360.rasp.count"]).toBe(100000);
		expect(out.ok && "shield360.rasp.snippet" in out.attrs).toBe(false);
	});
});

describe("reading findings", () => {
	const window = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-30T00:00:00Z") };

	it("carries the tenant's predicate, binds the app and folds by fingerprint", () => {
		const q = raspVulnQuery("cfg_a", window, true);
		expect(q).toContain(tenantPredicate("cfg_a"));
		expect(q).toContain("app = {app:String}");
		expect(q).toContain("GROUP BY fingerprint");
		expect(q).toContain("FROM shield360_rasp_vulnerabilities FINAL");
		expect(raspVulnQuery("cfg_a", window, false)).not.toContain("{app:String}");
	});

	it("parses the window, defaulting to 30 days and refusing more than 400", () => {
		const now = new Date("2026-10-30T00:00:00Z");
		const w = parseVulnWindow(new URLSearchParams(), now)!;
		expect(w.end).toEqual(now);
		expect(now.getTime() - w.start.getTime()).toBe(30 * 86_400_000);
		expect(parseVulnWindow(new URLSearchParams({ start: "2024-01-01T00:00:00Z", end: "2026-10-30T00:00:00Z" }))).toBeNull();
		expect(parseVulnWindow(new URLSearchParams({ start: "nonsense" }))).toBeNull();
		expect(parseVulnWindow(new URLSearchParams({ start: "2026-10-30T00:00:00Z", end: "2026-10-01T00:00:00Z" }))).toBeNull();
	});

	it("joins the stored statuses of this environment only and flags a fixed finding seen again", async () => {
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({
			data: [{ fingerprint: FP, rule: "vuln.sql_concat", sink: "pg.query", input_key: "query.email", route: "/api/orders/:id", method: "GET", apps: ["b", "a"], environments: ["prod"], first_seen: "2026-10-02 10:00:00.000", last_seen: "2026-10-29 10:00:00.000", count: "12" }],
			err: null,
		});
		(prisma.raspVulnerabilityStatus.findMany as jest.Mock).mockResolvedValue([{ fingerprint: FP, status: "fixed", note: null, updatedAt: new Date("2026-10-20T00:00:00Z") }]);
		const out = await listRaspVulnerabilities("cfg_a", window, "orders-api");
		expect((prisma.raspVulnerabilityStatus.findMany as jest.Mock).mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", fingerprint: { in: [FP] } });
		expect((intelligenceDataCollector as jest.Mock).mock.calls[0][0].query_params).toEqual({ app: "orders-api" });
		expect(out.vulnerabilities[0]).toMatchObject({ status: "fixed", seenSinceFixed: true, count: 12, apps: ["a", "b"] });
	});

	it("reads a missing table as nothing yet", async () => {
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: null, err: "Code: 60. DB::Exception: Table shield360_rasp_vulnerabilities doesn't exist" });
		expect(await listRaspVulnerabilities("cfg_a", window)).toEqual({ vulnerabilities: [], unavailable: true });
	});

	it("treats a finding nobody decided about as open", () => {
		expect(toVulnerability({ fingerprint: FP, last_seen: "2026-10-29 10:00:00.000" }, undefined)).toMatchObject({ status: "open", seenSinceFixed: false, statusUpdatedAt: null });
	});
});

describe("status input", () => {
	it.each([
		["no body", null, "body"],
		["an array", [], "body"],
		["a short fingerprint", { fingerprint: "abc", status: "fixed" }, "fingerprint"],
		["an unknown status", { fingerprint: FP, status: "ignored" }, "status"],
		["a long note", { fingerprint: FP, status: "fixed", note: "x".repeat(501) }, "note"],
		["a note with control characters", { fingerprint: FP, status: "fixed", note: "a\u0000b" }, "note"],
		["a note that is not text", { fingerprint: FP, status: "fixed", note: 3 }, "note"],
	])("refuses %s", (_label, body, reason) => {
		expect(parseVulnStatusInput(body)).toEqual({ ok: false, reason });
	});

	it("accepts a status with a note", () => {
		expect(parseVulnStatusInput({ fingerprint: FP.toUpperCase(), status: "accepted_risk", note: " Internal tool only. " })).toEqual({ ok: true, fingerprint: FP, status: "accepted_risk", note: "Internal tool only." });
	});
});

describe("the iast switch", () => {
	const options = { managed: true, storesContent: false };

	it("is off unless the settings say so, and sent only to switch it on", () => {
		expect(raspConfigBody(defaultRaspSettings("orders-api"), options)).not.toHaveProperty("iast");
		expect(raspConfigBody({ ...defaultRaspSettings("orders-api"), iast: true }, options).iast).toBe("on");
		expect(raspConfigBody({ ...defaultRaspSettings("orders-api"), iast: true }, { ...options, managed: false })).not.toHaveProperty("iast");
	});

	it("is read from the input and the stored row", () => {
		const parsed = parseRaspSettingsInput({ app: "orders-api", iast: true });
		expect(parsed.ok && parsed.settings.iast).toBe(true);
		expect(parseRaspSettingsInput({ app: "orders-api", iast: "yes" }).ok).toBe(false);
		const row = { app: "orders-api", enabled: true, killSwitch: false, snippets: false, mode: "monitor", attacks: {}, allowCommands: [], allowHosts: [], allowFileRoots: [] };
		expect(settingsOfRow({ ...row, iast: true }).iast).toBe(true);
		expect(settingsOfRow(row).iast).toBe(false);
	});
});
