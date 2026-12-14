/**
 * @jest-environment node
 *
 * SHIELD: uploads — the settings checks, merge and signed block; the shared
 * signature compiler (byte-identical with the TypeScript SDK's); YARA import
 * and its limits; the one-click actions; plain-word reasons and scanner
 * sentences; upload event attributes at ingest; scanner records; reputation
 * providers (no network); and the rules engine's Upload backdoor category.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { checkRaspEvent } from "@/lib/security/rasp/events";
import { RULE_PREFIX, RASP_ATTACK_TYPES } from "@/lib/security/rasp/types";
import { compileSignatures, matchSample } from "@/lib/security/rasp/upload-signatures";
import { applyUploadAction, parseUploadAction } from "@/lib/security/uploads/actions";
import { uploadSettingsAudit } from "@/lib/security/uploads/audit";
import { clearReputationCache, lookupHash, reputationVerdict, ReputationUnavailable } from "@/lib/security/uploads/reputation";
import { isClamAddress, mergeUploadSettings, parseUploadSettings, scannerSentence, signedUploads, storedUploadSettings, uploadReason } from "@/lib/security/uploads/shared";
import { checkScannerRecord } from "@/lib/security/uploads/store";
import { importYara, regexAnchor } from "@/lib/security/uploads/yara-import";
import { categoryLayers, RASP_TYPES_OF } from "@/lib/security/rules/compile";
import { compileHostRule } from "@/lib/security/rules/host";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

const REPO = join(__dirname, "..", "..", "..", "..", "..", "..", "..");

describe("shared files", () => {
	it("upload-signatures.ts and its rules are byte-identical with the TypeScript SDK and the contract", () => {
		expect(readFileSync(join(REPO, "src/client/src/lib/security/rasp/upload-signatures.ts")).equals(readFileSync(join(REPO, "sdk/typescript/src/rasp/upload-signatures.ts")))).toBe(true);
		expect(readFileSync(join(REPO, "src/client/src/lib/security/rasp/upload-signatures.json")).equals(readFileSync(join(REPO, "sdk/rasp/rules/upload-signatures.json")))).toBe(true);
	});

	it("knows the two upload attack types and their rule prefixes", () => {
		expect(RASP_ATTACK_TYPES).toEqual(expect.arrayContaining(["malicious_upload", "upload_backdoor"]));
		expect([RULE_PREFIX.malicious_upload, RULE_PREFIX.upload_backdoor]).toEqual(["upload", "backdoor"]);
	});
});

describe("settings", () => {
	it("accepts a full environment setting and refuses each bad field", () => {
		const ok = parseUploadSettings(
			{
				maxBytes: 1000,
				allow: ["image", "pdf"],
				servedDirs: ["/srv/app/public"],
				trusted: ["A".repeat(64)],
				rules: [{ id: "acme.x", title: "x", strings: [{ id: "a", text: "abc" }], condition: "any" }],
				deepScan: { mode: "block", scan: "async", timeoutMs: 3000, failMode: "closed", clamav: "tcp:clamav:3310", reputation: true },
				routes: [{ route: "/api/avatar", allow: ["image"], maxBytes: 10, mode: "block", deepScan: "monitor", scan: "sync", timeoutMs: 200, failMode: "open" }],
			},
			true
		);
		expect(ok.ok).toBe(true);
		expect(ok.ok && ok.settings.trusted).toEqual(["a".repeat(64)]);
		const bad: [unknown, string][] = [
			[{ maxBytes: 0 }, "max_bytes"],
			[{ allow: ["nope"] }, "allow"],
			[{ servedDirs: ["relative"] }, "served_dir"],
			[{ servedDirs: ["/srv/../etc"] }, "served_dir"],
			[{ trusted: ["xyz"] }, "trusted"],
			[{ deepScan: { mode: "maybe" } }, "deep_scan_mode"],
			[{ deepScan: { timeoutMs: 99 } }, "timeout"],
			[{ deepScan: { failMode: "sideways" } }, "fail_mode"],
			[{ deepScan: { clamav: "http://clamav" } }, "clamav"],
			[{ deepScan: { clamav: "unix:relative.sock" } }, "clamav"],
			[{ routes: [{ route: "no-slash" }] }, "route"],
			[{ routes: [{ route: "/a" }, { route: "/a" }] }, "route_duplicate"],
			[{ rules: [{ id: "x", title: "x", strings: [{ id: "a", regex: "(a+)+", anchor: "aaa" }], condition: "any" }] }, "signature_regex"],
			[{ surprise: 1 }, "unknown_field"],
		];
		for (const [input, code] of bad) {
			const r = parseUploadSettings(input, true);
			expect([input, r.ok ? "ok" : r.error.code]).toEqual([input, code]);
		}
		expect(parseUploadSettings({ rules: [] }, false)).toMatchObject({ ok: false, error: { code: "rules_environment_only" } });
	});

	it("caps signature size and complexity (no ReDoS, no huge rule sets)", () => {
		const big = { id: "b", title: "x", strings: Array.from({ length: 16 }, (_, i) => ({ id: `s${i}`, text: "y".repeat(256) })), condition: "any" };
		expect(parseUploadSettings({ rules: Array.from({ length: 20 }, (_, i) => ({ ...big, id: `b${i}` })) }, true)).toMatchObject({ ok: false, error: { code: "signature_too_large" } });
		expect(parseUploadSettings({ rules: Array.from({ length: 65 }, (_, i) => ({ id: `r${i}`, title: "t", strings: [{ id: "a", text: "abc" }], condition: "any" })) }, true)).toMatchObject({ ok: false, error: { code: "signature_too_many" } });
		const c = compileSignatures([{ id: "r", title: "t", strings: [{ id: "a", regex: "(a|aa)*b", anchor: "aaa" }], condition: "any" }]);
		const started = Date.now();
		expect(matchSample(c.signatures, new Uint8Array(2 * 1024 * 1024).fill(97))).toEqual([]);
		expect(Date.now() - started).toBeLessThan(5000);
	});

	it("drops what is no longer valid in a stored row, field by field", () => {
		expect(storedUploadSettings({ maxBytes: -5, allow: ["image"], deepScan: { mode: "block" } }, true)).toEqual({ allow: ["image"], deepScan: { mode: "block" } });
		expect(storedUploadSettings("junk", true)).toEqual({});
	});

	it("merges an app's overrides over the environment and builds the signed block", () => {
		const env = { allow: ["image"], trusted: ["a".repeat(64)], deepScan: { mode: "monitor" as const, clamav: "tcp:clamav:3310", failMode: "open" as const }, routes: [{ route: "/a", maxBytes: 1 }, { route: "/b" }], rules: [{ id: "r" }] };
		const app = { deepScan: { mode: "block" as const }, routes: [{ route: "/a", maxBytes: 2 }], trusted: ["b".repeat(64)] };
		const merged = mergeUploadSettings(env, app);
		expect(merged.deepScan).toEqual({ mode: "block", clamav: "tcp:clamav:3310", failMode: "open" });
		expect(merged.routes).toEqual([{ route: "/a", maxBytes: 2 }, { route: "/b" }]);
		expect(merged.trusted).toEqual(["a".repeat(64), "b".repeat(64)]);
		expect(merged.rules).toEqual([{ id: "r" }]);
		const signed = signedUploads({ ...merged, deepScan: { ...merged.deepScan, reputation: true } }, { reputationReady: false, testId: "abcdefgh12" });
		expect(signed.deepScan).toEqual({ mode: "block", scan: "sync", timeoutMs: 5000, failMode: "open", clamav: { address: "tcp:clamav:3310" }, testId: "abcdefgh12" });
		expect(signedUploads({ deepScan: { reputation: true } }, { reputationReady: true }).deepScan.reputation).toBe(true);
		expect(isClamAddress("unix:/var/run/clamav/clamd.ctl")).toBe(true);
		expect(isClamAddress("tcp:host:99999")).toBe(false);
	});

	it("keeps no key and no lists in the audit record", () => {
		const a = uploadSettingsAudit("", { deepScan: { mode: "off" } }, { deepScan: { mode: "block", clamav: "tcp:c:1" }, rules: [{}] }, "replaced", "virustotal");
		expect(a).toMatchObject({ scope: "environment", reputationKey: "replaced", clamavAddressChanged: true, signaturesChanged: true });
		expect(Object.values(a).some((v) => Array.isArray(v))).toBe(false);
		expect(Object.keys(a).length).toBeLessThanOrEqual(20);
	});
});

describe("YARA import", () => {
	it("imports text, hex, wide and regex strings with simple conditions", () => {
		const r = importYara(`
rule PHP_Shell : web {
  meta:
    description = "PHP shell"
  strings:
    $a = "<?php" nocase
    $b = { 3C 3F 70 68 70 }
    $c = /system\\s*\\(\\s*\\$_GET/
    $d = "cmd" wide
  condition:
    $a and ($b or $c) and not $d
}
rule two { strings: $x = "abcdef"
 condition: any of them
}`);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.rules.map((x) => x.id)).toEqual(["php_shell", "two"]);
		expect(r.rules[0]).toMatchObject({ title: "PHP shell", condition: "a and (b or c) and not d" });
		expect((r.rules[0].strings as { anchor?: string }[])[2].anchor).toBe("system");
		expect(compileSignatures(r.rules).errors).toEqual([]);
	});

	it.each([
		['rule a { strings: $a = { 4D ?? 5A } condition: $a }', "yara_unsupported"],
		['rule a { strings: $a = "abc" condition: filesize < 10 and $a }', "yara_unsupported"],
		['rule a { strings: $a = /abc/i condition: $a }', "yara_unsupported"],
		['rule a { strings: $a = /(a|b)c/ condition: $a }', "signature_anchor"],
		['import "pe"\nrule a { condition: pe.is_dll() }', "yara_unsupported"],
		["not yara at all", "yara"],
	])("refuses %s", (text, code) => {
		const r = importYara(text);
		expect(r.ok ? "ok" : r.code).toBe(code);
	});

	it("derives anchors only from text every match contains", () => {
		expect(regexAnchor("eval\\s*\\(\\s*\\$_POST")).toBe("$_POST");
		expect(regexAnchor("ab?cdef")).toBe("cdef");
		expect(regexAnchor("a|b")).toBeNull();
	});
});

describe("actions", () => {
	it("allows a type on a route and marks a file safe, once", () => {
		const a = parseUploadAction({ action: "allow_type", route: "/api/avatar", type: "pe" });
		expect(a).toEqual({ action: "allow_type", route: "/api/avatar", type: "pe" });
		const after = applyUploadAction({}, a!, { allow: ["image"] });
		expect(after?.routes).toEqual([{ route: "/api/avatar", allow: ["image", "pe"] }]);
		expect(applyUploadAction(after!, a!)).toBeNull();
		const safe = parseUploadAction({ action: "mark_safe", sha256: "F".repeat(64) })!;
		expect(applyUploadAction({}, safe)).toEqual({ trusted: ["f".repeat(64)] });
		expect(parseUploadAction({ action: "allow_type", route: "x", type: "pe" })).toBeNull();
		expect(parseUploadAction({ action: "mark_safe", sha256: "short" })).toBeNull();
	});
});

describe("plain words", () => {
	it("says what happened without a file name", () => {
		const text = uploadReason({ attack: "malicious_upload", rule: "upload.webshell", decision: "blocked", type: "php", ext: "jpg", signature: "php.eval_request", dest: "", action: "", route: "/api/avatar" });
		expect(text).toBe("Web shell (php.eval_request) in a PHP script disguised as a .jpg file: blocked on /api/avatar.");
		expect(uploadReason({ attack: "upload_backdoor", rule: "backdoor.write_served", decision: "blocked", type: "svg", ext: "svg", signature: "", dest: "/srv/app/public/uploads", action: "", route: "" })).toContain("/srv/app/public/uploads");
		expect(uploadReason({ attack: "malicious_upload", rule: "upload.malware", decision: "blocked", type: "pdf", ext: "pdf", signature: "Eicar", dest: "", action: "quarantined", route: "" })).toContain("moved to quarantine");
	});

	it("turns scanner status into a sentence with the fix", () => {
		const now = Date.parse("2026-11-20T12:10:00Z");
		const down = scannerSentence({ app: "payments-api", engine: "clamav", status: "unreachable", failMode: "open", since: "2026-11-20T12:00:00Z", failures: 9, testId: null, reportedAt: "" }, now);
		expect(down.text).toBe("ClamAV unreachable for 10 min on payments-api — uploads are being allowed (fail-open).");
		expect(down.tone).toBe("warn");
		expect(down.fix).toMatch(/clamd/);
		expect(scannerSentence({ app: "a", engine: "reputation", status: "timeout", failMode: "closed", since: "2026-11-20T12:09:50Z", failures: 1, testId: null, reportedAt: "" }, now)).toMatchObject({ tone: "danger" });
		expect(scannerSentence({ app: "a", engine: "clamav", status: "ok", failMode: "open", since: "", failures: 0, testId: null, reportedAt: "" }).tone).toBe("ok");
	});
});

describe("ingest", () => {
	const base = { "shield360.rasp.event_id": "a".repeat(32), "shield360.rasp.app": "orders-api", "shield360.rasp.decision": "blocked", "shield360.rasp.mode": "block", "shield360.rasp.sink": "request.upload" };
	it("keeps well-formed upload attributes on upload events only", () => {
		const r = checkRaspEvent(
			{ ...base, "shield360.rasp.attack": "malicious_upload", "shield360.rasp.rule": "upload.webshell", "shield360.rasp.upload.type": "php", "shield360.rasp.upload.ext": "jpg", "shield360.rasp.upload.size": "120", "shield360.rasp.upload.sha256": "b".repeat(64), "shield360.rasp.upload.signature": "php.eval_request", "shield360.rasp.upload.engine": "builtin", "shield360.rasp.upload.dest": "/srv/x", "shield360.rasp.upload.action": "nope" },
			{}
		);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.attrs).toMatchObject({ "shield360.rasp.upload.type": "php", "shield360.rasp.upload.size": 120, "shield360.rasp.upload.engine": "builtin" });
		expect(r.attrs["shield360.rasp.upload.dest"]).toBeUndefined();
		expect(r.attrs["shield360.rasp.upload.action"]).toBeUndefined();
		const b = checkRaspEvent({ ...base, "shield360.rasp.attack": "upload_backdoor", "shield360.rasp.rule": "backdoor.exec", "shield360.rasp.upload.dest": "/srv/app/uploads" }, {});
		expect(b.ok && b.attrs["shield360.rasp.upload.dest"]).toBe("/srv/app/uploads");
		const other = checkRaspEvent({ ...base, "shield360.rasp.attack": "sql_injection", "shield360.rasp.rule": "sqli.userinput", "shield360.rasp.upload.type": "php" }, {});
		expect(other.ok && other.attrs["shield360.rasp.upload.type"]).toBeUndefined();
		expect(checkRaspEvent({ ...base, "shield360.rasp.attack": "malicious_upload", "shield360.rasp.rule": "backdoor.exec" }, {}).ok).toBe(false);
	});

	it("checks scanner records", () => {
		const now = new Date("2026-11-20T12:00:00Z");
		expect(checkScannerRecord({ "shield360.rasp.scanner.engine": "clamav", "shield360.rasp.scanner.status": "unreachable", "shield360.rasp.scanner.fail_mode": "closed", "shield360.rasp.scanner.since": "2026-11-20T11:00:00Z", "shield360.rasp.scanner.failures": "4", "shield360.rasp.scanner.test_id": "abcdefgh12" }, "pay", now)).toMatchObject({ app: "pay", engine: "clamav", status: "unreachable", failMode: "closed", failures: 4, testId: "abcdefgh12" });
		expect(checkScannerRecord({ "shield360.rasp.scanner.engine": "virus", "shield360.rasp.scanner.status": "ok" }, "pay", now)).toBeNull();
		expect(checkScannerRecord({ "shield360.rasp.scanner.engine": "clamav", "shield360.rasp.scanner.status": "ok", "shield360.rasp.scanner.since": "2099-01-01T00:00:00Z" }, "pay", now)?.since).toEqual(now);
		expect(checkScannerRecord({ "shield360.rasp.scanner.engine": "clamav", "shield360.rasp.scanner.status": "ok" }, null, now)).toBeNull();
	});
});

describe("reputation", () => {
	beforeEach(() => clearReputationCache());
	const res = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;

	it("reads VirusTotal and MalwareBazaar answers, sending only the hash and the key header", async () => {
		const vt = jest.fn(async () => res(200, { data: { attributes: { last_analysis_stats: { malicious: 5 } } } }));
		expect(await lookupHash("virustotal", "k".repeat(16), "c".repeat(64), vt as unknown as typeof fetch)).toBe("malicious");
		const [url, init] = vt.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(`https://www.virustotal.com/api/v3/files/${"c".repeat(64)}`);
		expect((init.headers as Record<string, string>)["x-apikey"]).toBe("k".repeat(16));
		expect(await lookupHash("virustotal", "k", "c".repeat(64), (async () => res(404, {})) as unknown as typeof fetch)).toBe("unknown");
		expect(await lookupHash("virustotal", "k", "c".repeat(64), (async () => res(200, { data: { attributes: { last_analysis_stats: { malicious: 1 } } } })) as unknown as typeof fetch)).toBe("suspicious");
		expect(await lookupHash("malwarebazaar", "k", "c".repeat(64), (async () => res(200, { query_status: "ok" })) as unknown as typeof fetch)).toBe("malicious");
		expect(await lookupHash("malwarebazaar", "k", "c".repeat(64), (async () => res(200, { query_status: "hash_not_found" })) as unknown as typeof fetch)).toBe("unknown");
		await expect(lookupHash("virustotal", "k", "c".repeat(64), (async () => res(500, {})) as unknown as typeof fetch)).rejects.toBeInstanceOf(ReputationUnavailable);
		await expect(lookupHash("virustotal", "k", "c".repeat(64), (async () => { throw new Error("down"); }) as unknown as typeof fetch)).rejects.toBeInstanceOf(ReputationUnavailable);
	});

	it("caches per environment", async () => {
		const lookup = jest.fn(async () => "clean" as const);
		await reputationVerdict("cfg_a", { provider: "virustotal", key: "k" }, "d".repeat(64), lookup);
		await reputationVerdict("cfg_a", { provider: "virustotal", key: "k" }, "d".repeat(64), lookup);
		await reputationVerdict("cfg_b", { provider: "virustotal", key: "k" }, "d".repeat(64), lookup);
		expect(lookup).toHaveBeenCalledTimes(2);
	});
});

describe("rules engine", () => {
	it("has an Upload backdoor category across RASP and the host, with Edge's scan noted", () => {
		expect(RASP_TYPES_OF.upload_backdoor).toEqual(["malicious_upload", "upload_backdoor"]);
		expect(categoryLayers("upload_backdoor")).toEqual(["rasp"]);
		const rule = { id: "r1", enabled: true, threat: { kind: "attack", category: "upload_backdoor" } } as never;
		expect(compileHostRule(rule, { hosts: 2, ebpf: 2, auto: false }).status).toBe("report_only");
		// The host's note says what it sees for uploads (not credential reads).
		expect(compileHostRule(rule, { hosts: 2, ebpf: 2, auto: false }).notes.map((n) => n.code)).toContain("host_uploads");
	});
});
