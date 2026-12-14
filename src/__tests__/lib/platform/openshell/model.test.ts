/**
 * @jest-environment node
 */
// SHIELD: sandbox policy and OpenShell delivery — validation of the sandbox
// rules and paths (as enforcement settings too), the delivery target and the
// reports collectors send.

import { parseEnforcementSettings, storedEnforcementSettings, DEFAULT_ENFORCEMENT_SETTINGS, enforcementFingerprint } from "@/lib/platform/collector/enforcement-settings";
import { normaliseEgressHost, parseEgressRule, parseSandboxEgress, parseSandboxPaths, sandboxPathProblem, storedSandboxEgress } from "@/lib/platform/openshell/model";
import { parseDeliveryReport, parseOpenShellTarget, scrubDeliveryError, storedOpenShellTarget } from "@/lib/platform/openshell/target";

const RULE = { name: "github", hosts: ["API.GitHub.com."], ports: [443], protocol: "rest" as const, access: "read-only" as const, binaries: ["/usr/bin/gh"], mode: "block" as const };

describe("sandbox egress rules", () => {
	it("normalizes a valid rule and defaults what it leaves out", () => {
		expect(parseEgressRule(RULE)).toEqual({ ok: true, rule: { ...RULE, hosts: ["api.github.com"] } });
		expect(parseEgressRule({ name: "npm", hosts: ["registry.npmjs.org"] })).toEqual({
			ok: true,
			rule: { name: "npm", hosts: ["registry.npmjs.org"], ports: [443], protocol: "rest", access: "full", binaries: [], mode: "block" },
		});
		const custom = parseEgressRule({ name: "gh", hosts: ["api.github.com"], allow: [{ method: "get", path: "/repos/**" }], deny: [{ method: "DELETE", path: "/**" }] });
		expect(custom.ok && custom.rule).toMatchObject({ allow: [{ method: "GET", path: "/repos/**" }], deny: [{ method: "DELETE", path: "/**" }] });
		expect(custom.ok && custom.rule.access).toBeUndefined();
	});

	it.each([
		[{ ...RULE, name: "Bad Name" }, "invalid_name"],
		[{ ...RULE, hosts: [] }, "invalid_host"],
		[{ ...RULE, hosts: ["*.com"] }, "invalid_host"],
		[{ ...RULE, hosts: ["https://api.github.com/x"] }, "invalid_host"],
		[{ ...RULE, hosts: ["127.0.0.1"] }, "always_blocked_host"],
		[{ ...RULE, hosts: ["169.254.169.254"] }, "always_blocked_host"],
		[{ ...RULE, hosts: ["localhost"] }, "always_blocked_host"],
		[{ ...RULE, ports: [0] }, "invalid_port"],
		[{ ...RULE, ports: [6443] }, "blocked_port"],
		[{ ...RULE, protocol: "udp" }, "invalid_protocol"],
		[{ ...RULE, allow: [{ method: "GET", path: "/" }] }, "access_and_allow"],
		[{ ...RULE, protocol: "tcp" }, "tcp_with_requests"],
		[{ ...RULE, access: "admin" }, "invalid_access"],
		[{ name: "x", hosts: ["a.example.com"], allow: [{ method: "TRACE", path: "/" }] }, "invalid_method"],
		[{ name: "x", hosts: ["a.example.com"], deny: [{ method: "GET", path: "/../etc" }] }, "invalid_path"],
		[{ ...RULE, binaries: ["curl"] }, "invalid_binary"],
		[{ ...RULE, mode: "audit" }, "invalid_mode"],
	])("refuses %j (%s)", (input, reason) => {
		expect(parseEgressRule(input)).toEqual({ ok: false, reason });
	});

	it("accepts the wildcards OpenShell does", () => {
		expect(normaliseEgressHost("*.corp.example.com")).toEqual({ ok: true, host: "*.corp.example.com" });
		expect(normaliseEgressHost("**.example.com")).toEqual({ ok: true, host: "**.example.com" });
		expect(normaliseEgressHost("10.0.0.5")).toEqual({ ok: true, host: "10.0.0.5" });
	});

	it("refuses duplicate names and too many rules, and drops damaged stored rules whole", () => {
		expect(parseSandboxEgress([RULE, RULE])).toMatchObject({ ok: false, reason: "duplicate_name", index: 1 });
		expect(parseSandboxEgress(Array.from({ length: 51 }, (_, i) => ({ ...RULE, name: `r${i}` })))).toMatchObject({ ok: false, reason: "too_many" });
		const stored = storedSandboxEgress([RULE, { ...RULE, name: "broken", hosts: ["127.0.0.1"], deny: [{ method: "GET", path: "/" }] }]);
		expect(stored.map((r) => r.name)).toEqual(["github"]);
	});
});

describe("sandbox paths", () => {
	it.each([
		["/", "root"],
		["/home", "credential_store"],
		["/home/dev/.ssh", "credential_store"],
		["/root/.aws/credentials", "credential_store"],
		["/workspace/.env", "credential_store"],
		["/srv/keys/server.pem", "credential_store"],
		["/home/dev/.config/gcloud", "credential_store"],
		["/var/run/docker.sock", "control_socket"],
		["/run", "control_socket"],
		["relative/path", "invalid_path"],
		["/opt/../etc", "invalid_path"],
		["/opt/tools/", "invalid_path"],
		["/opt/*", "invalid_path"],
	])("refuses %s (%s)", (path, reason) => {
		expect(sandboxPathProblem(path)).toBe(reason);
	});

	it("accepts ordinary directories", () => {
		expect(parseSandboxPaths({ readOnly: ["/opt/tools", "/opt/tools"], readWrite: ["/workspace/cache"] })).toEqual({
			ok: true,
			paths: { readOnly: ["/opt/tools"], readWrite: ["/workspace/cache"] },
		});
		expect(parseSandboxPaths({ readOnly: [], other: [] })).toEqual({ ok: false, reason: "not_object" });
	});
});

describe("as enforcement settings", () => {
	it("are optional keys, validated with the rest of the policy", () => {
		const ok = parseEnforcementSettings({ ...DEFAULT_ENFORCEMENT_SETTINGS, sandboxEgress: [RULE], sandboxPaths: { readOnly: ["/opt"], readWrite: [] } }, { complete: true });
		expect(ok.ok).toBe(true);
		const bad = parseEnforcementSettings({ sandboxEgress: [{ ...RULE, ports: [6443] }] }, { complete: false });
		expect(bad).toMatchObject({ ok: false, error: "invalid_sandbox_egress", key: "sandboxEgress", detail: { reason: "blocked_port", index: 0, name: "github" } });
		const path = parseEnforcementSettings({ sandboxPaths: { readOnly: ["/root"] } }, { complete: false });
		expect(path).toMatchObject({ ok: false, error: "invalid_sandbox_paths", detail: { reason: "credential_store", path: "/root" } });
	});

	it("read stored rules leniently (dropping what no longer validates) and count in the fingerprint", () => {
		const stored = storedEnforcementSettings(JSON.stringify({ sandboxEgress: [RULE, { name: "x" }], sandboxPaths: { readOnly: ["/opt", "/"], readWrite: [] } }));
		expect((stored.sandboxEgress as unknown[]).length).toBe(1);
		expect(stored.sandboxPaths).toEqual({ readOnly: ["/opt"], readWrite: [] });
		expect(enforcementFingerprint({ ...DEFAULT_ENFORCEMENT_SETTINGS })).not.toBe(enforcementFingerprint({ ...DEFAULT_ENFORCEMENT_SETTINGS, sandboxEgress: [RULE] }));
		expect(enforcementFingerprint({ ...DEFAULT_ENFORCEMENT_SETTINGS })).toBe(enforcementFingerprint({ ...DEFAULT_ENFORCEMENT_SETTINGS, sandboxEgress: [] }));
	});
});

describe("delivery target", () => {
	it("keeps what a request leaves out and refuses anything unknown", () => {
		const current = { enabled: true, delivery: "global" as const, sandboxes: [], gateway: "gw" };
		expect(parseOpenShellTarget({ sandboxes: ["b", "a", "a"] }, current)).toEqual({ ok: true, target: { ...current, sandboxes: ["a", "b"] } });
		expect(parseOpenShellTarget({ gateway: "" }, current)).toEqual({ ok: true, target: { ...current, gateway: "" } });
		expect(parseOpenShellTarget({ endpoint: "x" })).toEqual({ ok: false, error: "unknown_field" });
		expect(parseOpenShellTarget({ gateway: "-g x" })).toEqual({ ok: false, error: "invalid_gateway" });
		expect(parseOpenShellTarget({ sandboxes: Array.from({ length: 101 }, (_, i) => `s${i}`) })).toEqual({ ok: false, error: "too_many_sandboxes" });
	});

	it("reads a damaged row as off", () => {
		expect(storedOpenShellTarget({ enabled: true, delivery: "nowhere", sandboxes: [], gateway: "" }).enabled).toBe(false);
		expect(storedOpenShellTarget(null).enabled).toBe(false);
	});
});

describe("delivery reports", () => {
	const report = { gateway: "", mode: "global", state: "applied", policyHash: "c".repeat(64), translatorVersion: "t", organisationVersion: 1, environmentVersion: null, sandboxes: [], error: "", openshellVersion: "0.1.5", appliedAt: "2026-10-23T10:00:00Z" };

	it("accepts a well-formed report", () => {
		expect(parseDeliveryReport(report)).toMatchObject({ state: "applied", appliedAt: "2026-10-23T10:00:00.000Z", environmentVersion: null });
	});

	it.each([
		["a bad state", { state: "ok" }],
		["a bad mode", { mode: "everywhere" }],
		["a bad hash", { policyHash: "xyz" }],
		["a negative version", { organisationVersion: -1 }],
		["a bad sandbox", { sandboxes: [{ name: "a b", state: "applied" }] }],
		["a bad date", { appliedAt: "yesterday" }],
	])("refuses %s", (_label, change) => {
		expect(parseDeliveryReport({ ...report, ...change })).toBeNull();
	});

	it("scrubs credentials out of errors", () => {
		const scrubbed = scrubDeliveryError("auth failed: Authorization: Bearer abcdefghijklmnop token=hunter2 " + "Zx9".repeat(20));
		expect(scrubbed).not.toMatch(/abcdefghijklmnop|hunter2|Zx9Zx9/);
		expect(scrubbed).toContain("auth failed");
	});
});
