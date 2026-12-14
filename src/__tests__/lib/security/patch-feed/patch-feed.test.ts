/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — the CVE protection feed: validation, the
 * Ed25519 signature, merge semantics, the feed being off without a key, the
 * load-and-refresh cache, the pull path, the sign script, and that the Edge
 * policy and the signed RASP config carry a feed-added entry.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FEED_ADVISORY, FEED_PACK, FEED_RULE, feedBody, feedDb, newKey, signDoc, type TestKey } from "../../../../../test-support/patch-feed";

const mockHolder: { db: ReturnType<typeof feedDb> | null } = { db: null };
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));

import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf, parseEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { matchAdvisories } from "@/lib/security/rasp/advisories";
import { DEFAULT_RULES, raspConfigBody } from "@/lib/security/rasp/config";
import { defaultRaspSettings } from "@/lib/security/rasp/types";
import { ensurePatchFeed, resetPatchFeedCache } from "@/lib/security/patch-feed/catalog";
import { checkFeedDocument } from "@/lib/security/patch-feed/document";
import { activePatchFeed, BUNDLED_CATALOG, getAdvisories, getEdgeRulePacks, getSdkPatchRules } from "@/lib/security/patch-feed/effective";
import { ingestPatchFeed } from "@/lib/security/patch-feed/ingest";
import { mergeCatalog } from "@/lib/security/patch-feed/merge";
import { pullPatchFeed } from "@/lib/security/patch-feed/pull";
import { patchFeedPublicKeys, verifyPatchFeedSignature } from "@/lib/security/patch-feed/signature";
import { validateFeedBody } from "@/lib/security/patch-feed/validate";

const KEY_ENV = "SHIELD360_PATCH_FEED_PUBLIC_KEY";
let key: TestKey;
let saved: string | undefined;

beforeAll(() => {
	key = newKey();
	saved = process.env[KEY_ENV];
});

afterAll(() => {
	if (saved === undefined) delete process.env[KEY_ENV];
	else process.env[KEY_ENV] = saved;
});

beforeEach(() => {
	mockHolder.db = feedDb();
	process.env[KEY_ENV] = key.publicPem;
	resetPatchFeedCache();
});

function configuredKeys() {
	const keys = patchFeedPublicKeys();
	if (!Array.isArray(keys)) throw new Error("no key");
	return keys;
}

const validate = (body: unknown) => validateFeedBody(body, BUNDLED_CATALOG);
const withPack = (over: Record<string, unknown>) => feedBody({ edgePacks: [{ ...FEED_PACK, ...over }] });
const withRule = (over: Record<string, unknown>) => feedBody({ sdkRules: [{ ...FEED_RULE, ...over }] });
const withAdvisory = (over: Record<string, unknown>) => feedBody({ advisories: [{ ...FEED_ADVISORY, ...over }] });

describe("feed validation", () => {
	it("lets a pack name its advisory by GitHub advisory id when there is no CVE", () => {
		expect(validate(withPack({ cve: "GHSA-2464-fhr4-w9xw" }))).toEqual(expect.objectContaining({ ok: true }));
	});

	it("accepts a well-formed feed, and the bundled lists themselves", () => {
		expect(validate(feedBody())).toEqual(expect.objectContaining({ ok: true }));
		// The bundled data obeys the same rules (packs without samples are checked by the Go tests).
		const bundled = JSON.parse(readFileSync(path.join(__dirname, "../../../../lib/platform/edge/rule-packs.json"), "utf8")).packs;
		const all = feedBody({ edgePacks: bundled, advisories: BUNDLED_CATALOG.advisories, sdkRules: BUNDLED_CATALOG.sdkRules });
		expect(validate(all)).toEqual(expect.objectContaining({ ok: true }));
	});

	it.each([
		["a rule id outside the pack range", withPack({ rules: [FEED_PACK.rules[0].replace("88000901", "941100")] }), "body.edgePacks[0].rules[0]", "rule_id_out_of_range"],
		["ctl:", withPack({ rules: [FEED_PACK.rules[0].replace("deny,", "pass,ctl:ruleEngine=Off,")] }), "body.edgePacks[0].rules[0]", "forbidden_action"],
		["exec:", withPack({ rules: [FEED_PACK.rules[0].replace("deny,", "exec:/bin/sh,")] }), "body.edgePacks[0].rules[0]", "forbidden_action"],
		["SecRuleEngine", withPack({ rules: ["SecRuleEngine Off"] }), "body.edgePacks[0].rules[0]", "not_a_rule_directive"],
		["Include", withPack({ rules: ["Include /etc/passwd"] }), "body.edgePacks[0].rules[0]", "not_a_rule_directive"],
		["two directives in one string", withPack({ rules: [`${FEED_PACK.rules[0]}\nSecRuleEngine Off`] }), "body.edgePacks[0].rules[0]", "multiple_lines"],
		["no id", withPack({ rules: ['SecRule ARGS "@rx x" "phase:1,deny"'] }), "body.edgePacks[0].rules[0]", "no_id"],
		["a rule over the length cap", withPack({ rules: [FEED_PACK.rules[0] + " ".repeat(5000)] }), "body.edgePacks[0].rules[0]", "too_long"],
		["no hits", withPack({ hits: [] }), "body.edgePacks[0].hits", "too_few"],
		["no misses", withPack({ misses: undefined }), "body.edgePacks[0].misses", "not_a_list"],
		["a bad pack id", withPack({ id: "Bad Id" }), "body.edgePacks[0].id", "invalid_format"],
		["a pack advisory id that is neither a CVE nor a GHSA id", withPack({ cve: "GHSA-1234-5678-ABCD" }), "body.edgePacks[0].cve", "invalid_format"],
		["an unknown pack field", withPack({ script: "x" }), "body.edgePacks[0].script", "unknown_field"],
		["a rule id a bundled pack holds", withPack({ rules: [FEED_PACK.rules[0].replace("88000901", "88000001")] }), "body.edgePacks[0].rules", "duplicate_rule_id"],
		["an unknown ecosystem", withAdvisory({ ecosystem: "rubygems" }), "body.advisories[0].ecosystem", "unknown_value"],
		["a range that is not a version", withAdvisory({ ranges: [["one", "2.0.0"]] }), "body.advisories[0].ranges[0][0]", "not_a_version"],
		["an empty range", withAdvisory({ ranges: [["2.0.0", "1.0.0"]] }), "body.advisories[0].ranges[0]", "empty_range"],
		["a plain-http reference", withAdvisory({ references: ["http://example.com"] }), "body.advisories[0].references[0]", "not_https"],
		["a virtual patch that does not exist", withAdvisory({ virtualPatch: "vp.nothing" }), "body.advisories[0].virtualPatch", "unknown_virtual_patch"],
		["a route patch id", withRule({ id: "vp.route.abcdef012345" }), "body.sdkRules[0].id", "reserved_id"],
		["an unknown target", withRule({ match: [{ target: "env", op: "present" }] }), "body.sdkRules[0].match[0].target", "unknown_value"],
		["a lookaround", withRule({ match: [{ target: "path", op: "regex", value: "^/(?=admin)" }] }), "body.sdkRules[0].match[0].value", "unsupported_pattern"],
		["a backreference", withRule({ match: [{ target: "body", op: "regex", value: "(a)\\1" }] }), "body.sdkRules[0].match[0].value", "unsupported_pattern"],
		["an action that is not block or monitor", withRule({ action: "kill" }), "body.sdkRules[0].action", "unknown_value"],
		["an unknown rule field", withRule({ code: "process.exit()" }), "body.sdkRules[0].code", "unknown_field"],
		["a bad version", feedBody({ version: "../x" }), "body.version", "invalid_format"],
		["a bad publishedAt", feedBody({ publishedAt: "yesterday" }), "body.publishedAt", "invalid_format"],
		["a duplicate id", feedBody({ sdkRules: [FEED_RULE, FEED_RULE] }), "body.sdkRules[1].id", "duplicate"],
	])("rejects the whole feed for %s", (_label, body, field, reason) => {
		expect(validate(body)).toEqual({ ok: false, field, reason });
	});

	it("accepts a withdrawal with nothing but the id", () => {
		expect(validate(feedBody({ edgePacks: [{ id: "log4shell", withdrawn: true }], advisories: [], sdkRules: [] }))).toEqual(expect.objectContaining({ ok: true }));
		expect(validate(feedBody({ edgePacks: [{ id: "log4shell", withdrawn: true, rules: [] }] }))).toEqual({ ok: false, field: "body.edgePacks[0].rules", reason: "unknown_field" });
		expect(validate(feedBody({ edgePacks: [{ id: "log4shell", withdrawn: false }] }))).toEqual({ ok: false, field: "body.edgePacks[0].withdrawn", reason: "must_be_true" });
	});

	it("refuses to withdraw a rule an advisory still points at", () => {
		const body = feedBody({ advisories: [], sdkRules: [{ id: "vp.react2shell", withdrawn: true }] });
		expect(validate(body)).toEqual({ ok: false, field: "body.sdkRules", reason: "unknown_virtual_patch" });
	});
});

describe("feed signature", () => {
	it("verifies a good signature, and not a tampered body or another key", () => {
		const keys = configuredKeys();
		const doc = signDoc(feedBody(), key);
		expect(verifyPatchFeedSignature(doc, keys)).toBe(true);
		expect(verifyPatchFeedSignature({ ...doc, body: { ...doc.body, version: "2026-11-21.2" } }, keys)).toBe(false);
		expect(verifyPatchFeedSignature(signDoc(feedBody(), newKey()), keys)).toBe(false);
		expect(verifyPatchFeedSignature({ ...doc, signature: "not base64!" }, keys)).toBe(false);
		// Key order does not matter: the canonical body is signed.
		const reordered = { ...doc, body: { sdkRules: doc.body.sdkRules, edgePacks: doc.body.edgePacks, advisories: doc.body.advisories, publishedAt: doc.body.publishedAt, version: doc.body.version } };
		expect(verifyPatchFeedSignature(reordered, keys)).toBe(true);
	});

	it("checks the signature before the rules", () => {
		const keys = configuredKeys();
		const bad = signDoc(feedBody({ version: "../x" }), newKey());
		expect(checkFeedDocument(bad, keys)).toEqual({ ok: false, kind: "signature" });
		expect(checkFeedDocument(signDoc(feedBody({ version: "../x" }), key), keys)).toEqual({ ok: false, kind: "invalid", field: "body.version", reason: "invalid_format" });
	});

	it("reads PEM, base64 SPKI and raw keys, several at once; refuses junk", () => {
		const other = newKey();
		const der = (pem: string) => pem.replace(/-----[^-]+-----|\s/g, "");
		expect(patchFeedPublicKeys({ [KEY_ENV]: `${key.publicPem}\n${other.publicPem}` })).toHaveLength(2);
		expect(patchFeedPublicKeys({ [KEY_ENV]: `${der(key.publicPem)},${der(other.publicPem)}` })).toHaveLength(2);
		const raw = Buffer.from(der(key.publicPem), "base64").subarray(12).toString("base64");
		const keys = patchFeedPublicKeys({ [KEY_ENV]: raw });
		expect(Array.isArray(keys) && verifyPatchFeedSignature(signDoc(feedBody(), key), keys)).toBe(true);
		expect(patchFeedPublicKeys({ [KEY_ENV]: "bm90IGEga2V5" })).toBe("invalid");
		expect(patchFeedPublicKeys({})).toBeNull();
	});
});

describe("merge", () => {
	const bundled = BUNDLED_CATALOG;

	it("adds new entries after the bundled ones", () => {
		const merged = mergeCatalog(bundled, feedBody());
		expect(merged.edgePacks.map((p) => p.id)).toEqual([...bundled.edgePacks.map((p) => p.id), FEED_PACK.id]);
		// Samples are for checking, not for Edge.
		expect(merged.edgePacks.at(-1)).toEqual({ id: FEED_PACK.id, cve: FEED_PACK.cve, rules: FEED_PACK.rules, title: FEED_PACK.title });
		expect(merged.sdkRules.at(-1)).toEqual(FEED_RULE);
		expect(merged.advisories.at(-1)).toEqual(FEED_ADVISORY);
	});

	it("supersedes a bundled entry in place", () => {
		const rules = ["SecRule ARGS_NAMES \"@rx (?i)class\\.\" \"id:88000301,phase:2,deny,status:403,log,msg:'v2'\""];
		const merged = mergeCatalog(bundled, feedBody({ edgePacks: [{ ...FEED_PACK, id: "spring4shell", cve: "CVE-2022-22965", rules }], advisories: [], sdkRules: [] }));
		const i = bundled.edgePacks.findIndex((p) => p.id === "spring4shell");
		expect(merged.edgePacks).toHaveLength(bundled.edgePacks.length);
		expect(merged.edgePacks[i].rules).toEqual(rules);
	});

	it("drops a bundled entry only when withdrawn", () => {
		const merged = mergeCatalog(bundled, feedBody({ edgePacks: [{ id: "log4shell", withdrawn: true }], advisories: [], sdkRules: [{ id: "vp.example-test-header", withdrawn: true }] }));
		expect(merged.edgePacks.map((p) => p.id)).not.toContain("log4shell");
		expect(merged.edgePacks).toHaveLength(bundled.edgePacks.length - 1);
		expect(merged.sdkRules.map((r) => r.id)).not.toContain("vp.example-test-header");
		// Everything the feed does not mention stays: the bundled list is the floor.
		expect(merged.advisories).toBe(bundled.advisories);
		expect(mergeCatalog(bundled, feedBody({ edgePacks: [], advisories: [], sdkRules: [] }))).toEqual(bundled);
		expect(mergeCatalog(bundled, null)).toBe(bundled);
	});
});

describe("the catalog in force", () => {
	it("is the bundled catalog, with no database read, while the key is unset", async () => {
		delete process.env[KEY_ENV];
		const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
		await ensurePatchFeed({ force: true });
		await ensurePatchFeed({ force: true });
		expect(getEdgeRulePacks()).toBe(BUNDLED_CATALOG.edgePacks);
		expect(getSdkPatchRules()).toBe(BUNDLED_CATALOG.sdkRules);
		expect(mockHolder.db!.patchFeedVersion.findMany).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(await ingestPatchFeed(signDoc(feedBody(), key), "publish")).toEqual({ ok: false, error: "disabled" });
		warn.mockRestore();
	});

	it("takes in a signed feed, serves it, and refuses an older one", async () => {
		expect(await ingestPatchFeed(signDoc(feedBody(), key), "publish", new Date("2026-11-21T10:01:00Z"))).toEqual({ ok: true, stored: true, version: "2026-11-21.1" });
		expect(activePatchFeed()).toEqual({ version: "2026-11-21.1", publishedAt: "2026-11-21T10:00:00.000Z" });
		expect(getEdgeRulePacks().map((p) => p.id)).toContain(FEED_PACK.id);
		expect(getAdvisories().map((a) => a.id)).toContain(FEED_ADVISORY.id);
		// The same version again is a no-op; an older one is refused (no rollback by replay).
		expect(await ingestPatchFeed(signDoc(feedBody(), key), "publish", new Date("2026-11-21T10:01:00Z"))).toEqual({ ok: true, stored: false, version: "2026-11-21.1" });
		const older = signDoc(feedBody({ version: "2026-11-20.1", publishedAt: "2026-11-20T10:00:00.000Z" }), key);
		expect(await ingestPatchFeed(older, "publish", new Date("2026-11-21T10:01:00Z"))).toEqual({ ok: false, error: "stale", active: "2026-11-21.1" });
		// A publishedAt far ahead of the clock is refused.
		const future = signDoc(feedBody({ version: "2026-12-01.1", publishedAt: "2026-12-01T10:00:00.000Z" }), key);
		expect(await ingestPatchFeed(future, "publish", new Date("2026-11-21T10:01:00Z"))).toEqual(expect.objectContaining({ ok: false, reason: "in_the_future" }));
		expect(mockHolder.db!.rows).toHaveLength(1);
	});

	it("serves only a stored feed that verifies under the key now configured", async () => {
		const db = mockHolder.db!;
		const good = signDoc(feedBody(), key);
		const forged = signDoc(feedBody({ version: "2026-11-22.1", publishedAt: "2026-11-22T10:00:00.000Z", edgePacks: [{ id: "log4shell", withdrawn: true }] }), newKey());
		await db.patchFeedVersion.create({ data: { version: "2026-11-21.1", publishedAt: new Date(good.body.publishedAt), document: JSON.stringify(good), source: "publish" } });
		await db.patchFeedVersion.create({ data: { version: "2026-11-22.1", publishedAt: new Date(forged.body.publishedAt), document: JSON.stringify(forged), source: "publish" } });
		await ensurePatchFeed({ force: true });
		expect(activePatchFeed()?.version).toBe("2026-11-21.1");
		expect(getEdgeRulePacks().map((p) => p.id)).toContain("log4shell");
		// Rotated to another key: nothing verifies, so the bundled catalog alone.
		process.env[KEY_ENV] = newKey().publicPem;
		await ensurePatchFeed({ force: true });
		expect(activePatchFeed()).toBeNull();
		expect(getEdgeRulePacks()).toBe(BUNDLED_CATALOG.edgePacks);
	});

	it("keeps what is in force when the database cannot be read", async () => {
		await ingestPatchFeed(signDoc(feedBody(), key), "publish", new Date("2026-11-21T10:01:00Z"));
		const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
		mockHolder.db!.patchFeedVersion.findMany.mockRejectedValueOnce(new Error("down"));
		await ensurePatchFeed({ force: true });
		expect(activePatchFeed()?.version).toBe("2026-11-21.1");
		warn.mockRestore();
	});

	it("reaches Edge's policy and the SDKs' signed config", async () => {
		await ingestPatchFeed(signDoc(feedBody(), key), "publish", new Date("2026-11-21T10:01:00Z"));
		// Edge: a settings save may turn the feed pack on, and the policy carries its rules.
		const waf = parseEdgeWaf({ rulePacks: [FEED_PACK.id] })!;
		expect(edgeWafPolicy(waf)!.rulePacks).toEqual([{ id: FEED_PACK.id, rules: FEED_PACK.rules }]);
		// SDKs: the feed rule follows the built-in ones in the signed config.
		const body = raspConfigBody(defaultRaspSettings("shop"), { managed: true, storesContent: false });
		expect(body.rules).toEqual([...DEFAULT_RULES.rules, FEED_RULE]);
		// Package matching sees the feed advisory.
		expect(matchAdvisories([{ app: "shop", ecosystem: "npm", name: "acme-cms", version: "1.3.0" }])).toEqual([expect.objectContaining({ advisory: FEED_ADVISORY.id, virtualPatch: FEED_RULE.id })]);
		// Withdrawn by a newer version: Edge is no longer sent it, though the saved settings still name it.
		const next = signDoc(feedBody({ version: "2026-11-21.2", publishedAt: "2026-11-21T11:00:00.000Z", edgePacks: [{ id: FEED_PACK.id, withdrawn: true }] }), key);
		expect(await ingestPatchFeed(next, "publish", new Date("2026-11-21T11:01:00Z"))).toEqual({ ok: true, stored: true, version: "2026-11-21.2" });
		expect(edgeWafPolicy(waf)).toBeUndefined();
		expect(edgeWafPolicy(emptyEdgeWaf())).toBeUndefined();
	});
});

describe("pull", () => {
	const URL_ENV = { SHIELD360_PATCH_FEED_URL: "https://feeds.example.com/patch-feed.json" };

	it("does nothing without the URL or the key", async () => {
		const fetchImpl = jest.fn();
		expect(await pullPatchFeed({ env: { [KEY_ENV]: key.publicPem }, fetchImpl })).toEqual({ ran: false, reason: "no_url" });
		expect(await pullPatchFeed({ env: { ...URL_ENV }, fetchImpl })).toEqual({ ran: false, reason: "no_key" });
		expect(await pullPatchFeed({ env: { SHIELD360_PATCH_FEED_URL: "https://u:p@x.example.com/", [KEY_ENV]: key.publicPem }, fetchImpl })).toEqual({ ran: false, reason: "invalid_url" });
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("fetches, verifies and stores; refuses a forged or broken file", async () => {
		const env = { ...URL_ENV, [KEY_ENV]: key.publicPem };
		const serve = (text: string, status = 200) => jest.fn(async () => ({ ok: status < 300, status, headers: new Headers(), text: async () => text }) as unknown as Response);
		expect(await pullPatchFeed({ env, fetchImpl: serve("nope", 500) })).toEqual({ ran: true, error: "fetch_failed" });
		expect(await pullPatchFeed({ env, fetchImpl: serve("{") })).toEqual({ ran: true, error: "malformed" });
		expect(await pullPatchFeed({ env, fetchImpl: serve(JSON.stringify(signDoc(feedBody(), newKey()))) })).toEqual({ ran: true, result: { ok: false, error: "signature" } });
		const fetchImpl = serve(JSON.stringify(signDoc(feedBody({ publishedAt: new Date(Date.now() - 1000).toISOString() }), key)));
		expect(await pullPatchFeed({ env, fetchImpl })).toEqual({ ran: true, result: { ok: true, stored: true, version: "2026-11-21.1" } });
		expect(fetchImpl).toHaveBeenCalledWith(URL_ENV.SHIELD360_PATCH_FEED_URL, expect.objectContaining({ method: "GET", credentials: "omit" }));
		expect(mockHolder.db!.rows[0].source).toBe("pull");
	});
});

describe("scripts/patch-feed/sign.mjs", () => {
	// SHIELD: virtual patching — signing is gated on the server's validation and
	// the Edge pack tests. A stand-in for cli/cmd/shield360-packtest records what
	// it was given and passes or fails on FAKE_PACKTEST (the Go tests cover the
	// real one: cli/cmd/shield360-packtest, cli/internal/edge/pack_isolation_test.go).
	const script = path.join(__dirname, "../../../../../scripts/patch-feed/sign.mjs");
	let dir: string;
	let fake: string;
	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "patch-feed-"));
		fake = path.join(dir, "packtest");
		writeFileSync(
			fake,
			[
				"#!/usr/bin/env node",
				'const fs = require("fs");',
				"const file = process.argv[process.argv.length - 1];",
				'fs.writeFileSync(process.env.FAKE_PACKTEST_SEEN, JSON.stringify({ args: process.argv.slice(2, -1), input: JSON.parse(fs.readFileSync(file, "utf8")) }));',
				'const ok = process.env.FAKE_PACKTEST !== "fail";',
				"process.stdout.write(JSON.stringify({ ok, packs: [] }));",
				'process.stderr.write(ok ? "1 pack(s) passed" : "FAIL acme-cms-rce");',
				"process.exit(ok ? 0 : 1);",
			].join("\n"),
			{ mode: 0o755 }
		);
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	function sign(body: unknown, mode: "pass" | "fail" = "pass", extra: string[] = []) {
		const bodyPath = path.join(dir, "body.json");
		const keyPath = path.join(dir, "key.pem");
		const outPath = path.join(dir, "feed.json");
		writeFileSync(bodyPath, JSON.stringify(body));
		writeFileSync(keyPath, key.privatePem, { mode: 0o600 });
		const env = { ...process.env, SHIELD360_PACKTEST_BIN: fake, FAKE_PACKTEST: mode, FAKE_PACKTEST_SEEN: path.join(dir, "seen.json") };
		try {
			const stdout = execFileSync(process.execPath, [script, ...extra, bodyPath, keyPath, outPath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env });
			return { status: 0, out: stdout, doc: JSON.parse(readFileSync(outPath, "utf8")) };
		} catch (error) {
			const e = error as { status: number; stderr: string };
			let written = true;
			try {
				readFileSync(outPath);
			} catch {
				written = false;
			}
			return { status: e.status, out: e.stderr, written };
		}
	}

	function seen() {
		return JSON.parse(readFileSync(path.join(dir, "seen.json"), "utf8"));
	}

	it("signs a body file with a key file into a document the server accepts, after the pack tests pass", async () => {
		const { publishedAt: _omitted, ...body } = feedBody();
		const res = sign(body, "pass", ["--budget", "2ms"]);
		expect(res.status).toBe(0);
		expect(res.out).not.toContain("PRIVATE KEY");
		expect(res.doc.body.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
		expect(await ingestPatchFeed(res.doc, "publish")).toEqual({ ok: true, stored: true, version: "2026-11-21.1" });
		// The pack tests saw the pack with its samples, and the budget.
		expect(seen().args).toEqual(["--budget", "2ms"]);
		expect(seen().input.edgePacks).toEqual([FEED_PACK]);
	});

	it("refuses to sign when the pack tests fail", () => {
		const res = sign(feedBody(), "fail");
		expect(res.status).toBe(1);
		expect(res.written).toBe(false);
		expect(res.out).toContain("FAIL acme-cms-rce");
		expect(res.out).toContain("nothing was signed");
	});

	it("refuses an Edge pack without hits and misses before running anything", () => {
		const { hits: _h, misses: _m, ...untested } = FEED_PACK;
		const res = sign(feedBody({ edgePacks: [untested], advisories: [], sdkRules: [] }));
		expect(res.status).toBe(1);
		expect(res.written).toBe(false);
		expect(res.out).toContain("body.edgePacks[0].hits");
	});

	it("refuses an SDK rule the server's validator refuses", () => {
		const res = sign(feedBody({ sdkRules: [{ ...FEED_RULE, match: [{ target: "query", op: "regex", value: "(?=x)" }] }] }));
		expect(res.status).toBe(1);
		expect(res.written).toBe(false);
		expect(res.out).toContain("body.sdkRules[0].match[0].value unsupported_pattern");
	});

	it("signs a body with no Edge packs without running the pack tests", () => {
		const res = sign(feedBody({ edgePacks: [], advisories: [{ ...FEED_ADVISORY, edgePack: undefined }] }));
		expect(res.status).toBe(0);
		expect(() => seen()).toThrow();
	});
});
