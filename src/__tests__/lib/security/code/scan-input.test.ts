/**
 * SHIELD: code security — the scan payload `shield360 scan` sends is checked
 * field by field; a secret can only be rule, file and line; AI components are
 * flagged from the package name and ecosystem.
 */
import { isAiComponent } from "@/lib/security/code/ai-components";
import { CODE_SCAN_LIMITS, codeFindingFingerprint, parseCodeScan } from "@/lib/security/code/scan-input";

const vulnerability = { id: "CVE-2026-2", aliases: ["GHSA-aaaa-bbbb-cccc"], package: "undici", version: "5.0.0", fixedVersion: "5.1.0", ecosystem: "npm", severity: "CRITICAL", cvss: 9.8, title: "critical one", cwe: ["CWE-20"], published: "2026-10-08T23:17:04.01Z", file: "package-lock.json" };

const payload = (over: Record<string, unknown> = {}) => ({
	schema: 1,
	app: "orders",
	target: { type: "filesystem", name: "orders" },
	commit: "ABCDEF1",
	branch: "main",
	scanner: { name: "trivy", version: "0.76.1" },
	components: [
		{ name: "openai", version: "4.20.0", ecosystem: "npm", purl: "pkg:npm/openai@4.20.0", direct: true, file: "package-lock.json" },
		{ name: "undici", version: "5.0.0", ecosystem: "npm" },
	],
	vulnerabilities: [vulnerability],
	misconfigurations: [{ id: "DS-0002", type: "dockerfile", title: "Image user should not be 'root'", severity: "HIGH", file: "Dockerfile", resolution: "Add USER" }],
	secrets: [{ rule: "aws-access-key-id", category: "AWS", severity: "CRITICAL", title: "AWS Access Key ID", file: "config/settings.yaml", line: 3, match: "THE-SECRET-VALUE" }],
	...over,
});

describe("parseCodeScan", () => {
	it("accepts the CLI's payload and flags AI components", () => {
		const parsed = parseCodeScan(payload());
		if (!parsed.ok) throw new Error(parsed.reason);
		const { scan } = parsed;
		expect(scan).toMatchObject({ app: "orders", targetType: "filesystem", commit: "abcdef1", branch: "main", scannerVersion: "0.76.1" });
		expect(scan.components.map((c) => [c.name, c.aiComponent])).toEqual([["openai", true], ["undici", false]]);
		expect(scan.findings.map((f) => f.kind)).toEqual(["vulnerability", "misconfiguration", "secret"]);
		expect(scan.findings[0]).toMatchObject({
			ruleId: "CVE-2026-2",
			packageName: "undici",
			severity: "CRITICAL",
			cvss: 9.8,
			fingerprint: codeFindingFingerprint("vulnerability", "orders", "CVE-2026-2", "undici", "package-lock.json"),
		});
		expect(scan.findings[2]).toMatchObject({ ruleId: "aws-access-key-id", file: "config/settings.yaml", line: 3 });
	});

	it("never keeps a field that could carry a secret's value", () => {
		expect(JSON.stringify(parseCodeScan(payload()))).not.toContain("THE-SECRET-VALUE");
	});

	it("keeps a finding's fingerprint across versions of the same package", () => {
		const a = parseCodeScan(payload());
		const b = parseCodeScan(payload({ vulnerabilities: [{ ...vulnerability, version: "5.0.1" }] }));
		if (!a.ok || !b.ok) throw new Error("refused");
		expect(a.scan.findings[0].fingerprint).toBe(b.scan.findings[0].fingerprint);
	});

	it.each([
		["schema", { schema: 2 }],
		["app", { app: "" }],
		["app", { app: "bad\nname" }],
		["target.type", { target: { type: "repo", name: "x" } }],
		["target.name", { target: { type: "filesystem", name: "/Users/someone/src/orders" } }],
		["scanner", { scanner: { name: "grype", version: "1" } }],
		["commit", { commit: "not-a-sha" }],
		["vulnerabilities.severity", { vulnerabilities: [{ id: "CVE-1", package: "p", version: "1", ecosystem: "npm", severity: "BAD" }] }],
		["vulnerabilities.cvss", { vulnerabilities: [{ id: "CVE-1", package: "p", version: "1", ecosystem: "npm", severity: "LOW", cvss: 11 }] }],
		["vulnerabilities.id", { vulnerabilities: [{ id: "CVE 1; drop", package: "p", version: "1", ecosystem: "npm", severity: "LOW" }] }],
		["secrets.line", { secrets: [{ rule: "r", severity: "LOW", file: "f", line: -1 }] }],
		["components", { components: "nope" }],
	])("refuses a bad %s", (reason, over) => {
		expect(parseCodeScan(payload(over))).toEqual({ ok: false, reason });
	});

	it("refuses a list longer than the CLI's cap rather than cutting it", () => {
		const many = Array.from({ length: CODE_SCAN_LIMITS.secrets + 1 }, () => ({ rule: "r", severity: "LOW", file: "f" }));
		expect(parseCodeScan(payload({ secrets: many }))).toEqual({ ok: false, reason: "secrets" });
	});

	it("refuses what is not an object", () => {
		expect(parseCodeScan(null)).toEqual({ ok: false, reason: "body" });
		expect(parseCodeScan([])).toEqual({ ok: false, reason: "body" });
	});
});

describe("code findings (Shield360's code rules)", () => {
	const code = { rule: "py.ai.llm-output-eval", title: "Model output is run as code", severity: "CRITICAL", cwe: ["CWE-94"], file: "src/app.py", line: 31, endLine: 31, column: 5, fingerprint: "7e837bad23707951bd5f03190b25c031" };

	it("keeps rule, title, severity, CWE, file and line, and nothing that could hold code", () => {
		const parsed = parseCodeScan(payload({ codeFindings: [{ ...code, snippet: "eval(r.choices[0].message.content)" }] }));
		if (!parsed.ok) throw new Error(parsed.reason);
		const f = parsed.scan.findings.find((x) => x.kind === "code");
		expect(f).toMatchObject({ ruleId: "py.ai.llm-output-eval", severity: "CRITICAL", cwe: ["CWE-94"], file: "src/app.py", line: 31, aiComponent: true });
		expect(JSON.stringify(parsed.scan)).not.toContain("choices");
	});

	it("tells apart two matches of one rule in one file, and keeps each across scans", () => {
		const other = { ...code, line: 40, fingerprint: "0".repeat(32) };
		const first = parseCodeScan(payload({ codeFindings: [code, other] }));
		const again = parseCodeScan(payload({ codeFindings: [{ ...code, line: 33 }] }));
		if (!first.ok || !again.ok) throw new Error("refused");
		const [a, b] = first.scan.findings.filter((x) => x.kind === "code");
		expect(a.fingerprint).not.toBe(b.fingerprint);
		expect(again.scan.findings.find((x) => x.kind === "code")?.fingerprint).toBe(a.fingerprint);
	});

	it("marks only AI rules as AI findings", () => {
		const parsed = parseCodeScan(payload({ codeFindings: [code, { ...code, rule: "sql.string-built-query" }, { ...code, rule: "ai.provider-key-hardcoded" }] }));
		if (!parsed.ok) throw new Error(parsed.reason);
		expect(parsed.scan.findings.filter((x) => x.kind === "code").map((x) => x.aiComponent)).toEqual([true, false, true]);
	});

	it("keeps cost rules apart as cost findings, never AI findings, with their own fingerprint", () => {
		const cost = { ...code, rule: "py.cost.db-query-in-loop", title: "Database query inside a loop (N+1)", severity: "MEDIUM" };
		const parsed = parseCodeScan(payload({ codeFindings: [cost, { ...cost, rule: "cost.select-star" }, { ...cost, rule: "ai.cost-looking" }] }));
		if (!parsed.ok) throw new Error(parsed.reason);
		const kinds = parsed.scan.findings.filter((x) => x.kind === "code" || x.kind === "cost").map((x) => [x.ruleId, x.kind, x.aiComponent]);
		expect(kinds).toEqual([
			["py.cost.db-query-in-loop", "cost", false],
			["cost.select-star", "cost", false],
			["ai.cost-looking", "code", true],
		]);
		const asCode = parseCodeScan(payload({ codeFindings: [{ ...cost, rule: "py.costly" }] }));
		if (!asCode.ok) throw new Error("refused");
		expect(asCode.scan.findings.find((x) => x.ruleId === "py.costly")?.kind).toBe("code");
	});

	it("accepts payloads without code findings", () => {
		expect(parseCodeScan(payload()).ok).toBe(true);
		expect(parseCodeScan(payload({ codeFindings: [] })).ok).toBe(true);
	});

	it.each([
		["rule", { rule: "Bad Rule" }],
		["file", { file: "/home/me/app/src/app.py" }],
		["file", { file: "C:/work/app.py" }],
		["file", { file: "../../etc/passwd" }],
		["line", { line: 0 }],
		["line", { line: "31" }],
		["fingerprint", { fingerprint: "xyz" }],
		["severity", { severity: "SEVERE" }],
		["title", { title: "" }],
	])("refuses a bad %s", (field, change) => {
		expect(parseCodeScan(payload({ codeFindings: [{ ...code, ...change }] }))).toEqual({ ok: false, reason: `codeFindings.${field}` });
	});

	it("refuses more code findings than the CLI sends", () => {
		const many = Array.from({ length: CODE_SCAN_LIMITS.codeFindings + 1 }, () => code);
		expect(parseCodeScan(payload({ codeFindings: many }))).toEqual({ ok: false, reason: "codeFindings" });
	});
});

describe("isAiComponent", () => {
	it.each([
		["npm", "@anthropic-ai/sdk", true],
		["npm", "@langchain/core", true],
		["npm", "express", false],
		["pip", "langchain-core", true],
		["poetry", "LlamA.Index", true],
		["pip", "requests", false],
		["gomod", "github.com/openai/openai-go", true],
		["jar", "dev.langchain4j:langchain4j-open-ai", true],
		["nuget", "Microsoft.SemanticKernel.Core", true],
		["debian", "openai", false],
	])("%s %s → %s", (ecosystem, name, want) => {
		expect(isAiComponent(ecosystem, name)).toBe(want);
	});
});

// SHIELD: where a running image runs (shield360 scan --cluster).
describe("parseCodeScan runtime", () => {
	const runtime = { cluster: "thinkfleet", workloads: [{ namespace: "shop", kind: "Deployment", name: "web", pods: 2 }], pods: 2, nodes: 2, seenAt: "2026-11-04T19:00:00Z" };
	const image = (rt: unknown) => payload({ target: { type: "image", name: "acme/web@sha256:" + "1".repeat(64) }, secrets: [], runtime: rt });

	it("keeps where an image runs", () => {
		const parsed = parseCodeScan(image(runtime));
		if (!parsed.ok) throw new Error(parsed.reason);
		expect(parsed.scan.runtime).toEqual({ ...runtime, seenAt: "2026-11-04T19:00:00.000Z" });
	});

	it("refuses a malformed runtime, and ignores one on a directory scan", () => {
		for (const bad of [
			"yes",
			{ ...runtime, cluster: "bad name" },
			{ ...runtime, pods: -1 },
			{ ...runtime, workloads: [{ namespace: "Shop", kind: "Deployment", name: "web", pods: 1 }] },
			{ ...runtime, workloads: [{ namespace: "shop", kind: "Deploy ment", name: "web", pods: 1 }] },
			{ ...runtime, workloads: Array.from({ length: 201 }, () => runtime.workloads[0]) },
		]) {
			const parsed = parseCodeScan(image(bad));
			expect([bad, parsed.ok]).toEqual([bad, false]);
		}
		const dir = parseCodeScan(payload({ runtime }));
		expect(dir.ok && dir.scan.runtime).toBeNull();
		const none = parseCodeScan(image(undefined));
		expect(none.ok && none.scan.runtime).toBeNull();
	});
});
