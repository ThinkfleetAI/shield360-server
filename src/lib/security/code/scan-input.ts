import { createHash } from "crypto";
import { isAiComponent } from "./ai-components";

// SHIELD: code security — what POST /api/code-security/scans accepts.
//
// The body is the payload `shield360 scan` builds (cli/internal/scan/report.go,
// schema 1). Every field is checked for type, shape and length; a list longer
// than the CLI's cap is refused rather than cut, because a client that sends
// one is not the CLI. A secret arrives as rule, file and line: there is no
// field that could carry its value, and an unknown field is ignored.
//
// SHIELD: code findings (kind "code") come from Shield360's own code rules
// (cli/internal/codescan): rule, title, severity, CWE, file and lines, and the
// CLI's hash of the matched code. No code is sent, so none is stored.

export const CODE_SCAN_SCHEMA = 1;

/** A code rule's id, as cli/internal/codescan accepts it. */
const CODE_RULE_ID = /^[a-z0-9][a-z0-9._-]{2,79}$/;
export const CODE_SCAN_MAX_BYTES = 16 * 1024 * 1024;

export const CODE_SCAN_LIMITS = {
	components: 20000,
	vulnerabilities: 10000,
	misconfigurations: 2000,
	secrets: 1000,
	codeFindings: 5000,
} as const;

export const CODE_SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"] as const;
export type CodeSeverity = (typeof CODE_SEVERITIES)[number];
/** SHIELD: code cost — "cost" is a finding from a cost rule (cost.*, py.cost.*): code that costs money to run, not a flaw. */
export type CodeFindingKind = "vulnerability" | "misconfiguration" | "secret" | "code" | "cost";

/** A rule id from the CLI's cost rule sets. */
export const isCostRule = (ruleId: string) => /^(py\.)?cost\./.test(ruleId);

export type CodeScanFindingInput = {
	kind: CodeFindingKind;
	fingerprint: string;
	ruleId: string;
	aliases: string[];
	packageName: string | null;
	packageVersion: string | null;
	fixedVersion: string | null;
	ecosystem: string | null;
	purl: string | null;
	severity: CodeSeverity;
	cvss: number | null;
	title: string;
	cwe: string[];
	publishedAt: Date | null;
	file: string;
	line: number | null;
	resolution: string | null;
	aiComponent: boolean;
};

export type CodeScanComponentInput = {
	name: string;
	version: string;
	ecosystem: string;
	purl: string | null;
	direct: boolean;
	file: string | null;
	aiComponent: boolean;
};

/** SHIELD: runtime SCA and repository scanning add the two server-side target types. */
export const CODE_SCAN_TARGET_TYPES = ["filesystem", "image", "runtime", "repository"] as const;
export type CodeScanTargetType = (typeof CODE_SCAN_TARGET_TYPES)[number];

export type CodeScanInput = {
	app: string;
	/** filesystem and image come from `shield360 scan`; runtime and repository are matched server-side (dependency-scan.ts). */
	targetType: CodeScanTargetType;
	targetName: string;
	commit: string | null;
	branch: string | null;
	scanner: string;
	scannerVersion: string;
	truncated: boolean;
	components: CodeScanComponentInput[];
	findings: CodeScanFindingInput[];
	/** SHIELD: where a running image runs (`shield360 scan --cluster`), or null. */
	runtime?: CodeScanRuntime | null;
};

/** Where a running image runs: the cluster, the workloads and their pods, the nodes. */
export type CodeScanRuntime = {
	cluster: string;
	workloads: { namespace: string; kind: string; name: string; pods: number }[];
	pods: number;
	nodes: number;
	seenAt: string;
};

const K8S_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
const K8S_KIND = /^[A-Za-z]{1,40}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function runtimeOf(value: unknown): CodeScanRuntime | null {
	if (value === undefined || value === null) return null;
	if (!isObject(value)) throw new Invalid("runtime");
	const cluster = req(value.cluster, "runtime.cluster", 100, LABEL);
	const count = (v: unknown, field: string) => {
		if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1_000_000) throw new Invalid(field);
		return v;
	};
	const workloads = list(value.workloads, "runtime.workloads", 200).map((w) => {
		if (!isObject(w)) throw new Invalid("runtime.workloads");
		return {
			namespace: req(w.namespace, "runtime.workloads.namespace", 63, K8S_NAME),
			kind: req(w.kind, "runtime.workloads.kind", 40, K8S_KIND),
			name: req(w.name, "runtime.workloads.name", 253, K8S_NAME),
			pods: count(w.pods, "runtime.workloads.pods"),
		};
	});
	const seen = date(value.seenAt, "runtime.seenAt");
	return { cluster, workloads, pods: count(value.pods, "runtime.pods"), nodes: count(value.nodes, "runtime.nodes"), seenAt: (seen ?? new Date()).toISOString() };
}

export type ParsedCodeScan = { ok: true; scan: CodeScanInput } | { ok: false; reason: string };

type Raw = Record<string, unknown>;

class Invalid extends Error {}

const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/** App names as the SDKs and RASP use them. */
const APP = /^[A-Za-z0-9][A-Za-z0-9 ._:/@-]{0,127}$/;
/** No control characters, which would let a value forge lines in a log or a CSV export. */
const CONTROL = /[\u0000-\u001f\u007f]/;

function str(value: unknown, field: string, max: number, opts: { optional?: boolean; shape?: RegExp } = {}): string | null {
	if (value === undefined || value === null || value === "") {
		if (opts.optional) return null;
		throw new Invalid(field);
	}
	if (typeof value !== "string") throw new Invalid(field);
	const v = value.trim();
	if (!v) {
		if (opts.optional) return null;
		throw new Invalid(field);
	}
	if (v.length > max || CONTROL.test(v) || (opts.shape && !opts.shape.test(v))) throw new Invalid(field);
	return v;
}

function req(value: unknown, field: string, max: number, shape?: RegExp): string {
	return str(value, field, max, { shape }) as string;
}

function list(value: unknown, field: string, max: number): unknown[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.length > max) throw new Invalid(field);
	return value;
}

function strings(value: unknown, field: string, maxItems: number, maxLength: number): string[] {
	return list(value, field, maxItems).map((v) => req(v, field, maxLength));
}

function severity(value: unknown, field: string): CodeSeverity {
	const v = typeof value === "string" ? value.trim().toUpperCase() : "";
	if (!(CODE_SEVERITIES as readonly string[]).includes(v)) throw new Invalid(field);
	return v as CodeSeverity;
}

function bool(value: unknown, field: string): boolean {
	if (value === undefined || value === null) return false;
	if (typeof value !== "boolean") throw new Invalid(field);
	return value;
}

function date(value: unknown, field: string): Date | null {
	const v = str(value, field, 40, { optional: true });
	if (!v) return null;
	const d = new Date(v);
	if (Number.isNaN(d.getTime())) throw new Invalid(field);
	return d;
}

/** SHA-256 of kind, app, rule, package and file (NUL-separated), first 32 hex. The version is left out, so a status outlives an upgrade that leaves the finding in place. */
export function codeFindingFingerprint(kind: CodeFindingKind, app: string, ruleId: string, pkg: string, file: string, line = ""): string {
	return createHash("sha256").update([kind, app, ruleId, pkg, file, line].join("\u0000")).digest("hex").slice(0, 32);
}

/** A scan payload as it may be stored, or the first field that is wrong. */
export function parseCodeScan(body: unknown): ParsedCodeScan {
	try {
		if (!isObject(body)) throw new Invalid("body");
		if (body.schema !== CODE_SCAN_SCHEMA) throw new Invalid("schema");
		const app = req(body.app, "app", 128, APP);
		const target = isObject(body.target) ? body.target : null;
		if (!target) throw new Invalid("target");
		const targetType = req(target.type, "target.type", 20);
		if (targetType !== "filesystem" && targetType !== "image") throw new Invalid("target.type");
		const targetName = req(target.name, "target.name", 255);
		// A directory's name, not a path: refuse anything that names one.
		if (targetType === "filesystem" && /[\\/]/.test(targetName)) throw new Invalid("target.name");
		const scanner = isObject(body.scanner) ? body.scanner : null;
		if (!scanner || scanner.name !== "trivy") throw new Invalid("scanner");
		const scannerVersion = req(scanner.version, "scanner.version", 40, /^[\w.+-]+$/);
		const commit = str(body.commit, "commit", 40, { optional: true, shape: /^[0-9a-f]{7,40}$/i });
		const branch = str(body.branch, "branch", 200, { optional: true, shape: /^[\w./-]+$/ });

		const components: CodeScanComponentInput[] = list(body.components, "components", CODE_SCAN_LIMITS.components).map((raw) => {
			if (!isObject(raw)) throw new Invalid("components");
			const ecosystem = req(raw.ecosystem, "components.ecosystem", 40, /^[\w.-]+$/);
			const name = req(raw.name, "components.name", 200);
			return {
				name,
				version: req(raw.version, "components.version", 200),
				ecosystem,
				purl: str(raw.purl, "components.purl", 400, { optional: true, shape: /^pkg:/ }),
				direct: bool(raw.direct, "components.direct"),
				file: str(raw.file, "components.file", 300, { optional: true }),
				aiComponent: isAiComponent(ecosystem, name),
			};
		});

		const findings: CodeScanFindingInput[] = [];
		for (const raw of list(body.vulnerabilities, "vulnerabilities", CODE_SCAN_LIMITS.vulnerabilities)) {
			if (!isObject(raw)) throw new Invalid("vulnerabilities");
			const ruleId = req(raw.id, "vulnerabilities.id", 80, /^[\w.:-]+$/);
			const pkg = req(raw.package, "vulnerabilities.package", 200);
			const ecosystem = req(raw.ecosystem, "vulnerabilities.ecosystem", 40, /^[\w.-]+$/);
			const file = str(raw.file, "vulnerabilities.file", 300, { optional: true }) ?? "";
			const cvss = raw.cvss === undefined || raw.cvss === null ? null : raw.cvss;
			if (cvss !== null && (typeof cvss !== "number" || !Number.isFinite(cvss) || cvss < 0 || cvss > 10)) throw new Invalid("vulnerabilities.cvss");
			findings.push({
				kind: "vulnerability",
				fingerprint: codeFindingFingerprint("vulnerability", app, ruleId, pkg, file),
				ruleId,
				aliases: strings(raw.aliases, "vulnerabilities.aliases", 10, 80),
				packageName: pkg,
				packageVersion: req(raw.version, "vulnerabilities.version", 200),
				fixedVersion: str(raw.fixedVersion, "vulnerabilities.fixedVersion", 200, { optional: true }),
				ecosystem,
				purl: str(raw.purl, "vulnerabilities.purl", 400, { optional: true, shape: /^pkg:/ }),
				severity: severity(raw.severity, "vulnerabilities.severity"),
				cvss: cvss as number | null,
				title: str(raw.title, "vulnerabilities.title", 300, { optional: true }) ?? ruleId,
				cwe: strings(raw.cwe, "vulnerabilities.cwe", 10, 20),
				publishedAt: date(raw.published, "vulnerabilities.published"),
				file,
				line: null,
				resolution: null,
				aiComponent: isAiComponent(ecosystem, pkg),
			});
		}
		for (const raw of list(body.misconfigurations, "misconfigurations", CODE_SCAN_LIMITS.misconfigurations)) {
			if (!isObject(raw)) throw new Invalid("misconfigurations");
			const ruleId = req(raw.id, "misconfigurations.id", 80, /^[\w.:-]+$/);
			const file = req(raw.file, "misconfigurations.file", 300);
			findings.push({
				kind: "misconfiguration",
				fingerprint: codeFindingFingerprint("misconfiguration", app, ruleId, "", file),
				ruleId,
				aliases: [],
				packageName: null,
				packageVersion: null,
				fixedVersion: null,
				ecosystem: str(raw.type, "misconfigurations.type", 40, { optional: true, shape: /^[\w.-]+$/ }),
				purl: null,
				severity: severity(raw.severity, "misconfigurations.severity"),
				cvss: null,
				title: req(raw.title, "misconfigurations.title", 300),
				cwe: [],
				publishedAt: null,
				file,
				line: null,
				resolution: str(raw.resolution, "misconfigurations.resolution", 300, { optional: true }),
				aiComponent: false,
			});
		}
		for (const raw of list(body.secrets, "secrets", CODE_SCAN_LIMITS.secrets)) {
			if (!isObject(raw)) throw new Invalid("secrets");
			const ruleId = req(raw.rule, "secrets.rule", 80, /^[\w.:-]+$/);
			const file = req(raw.file, "secrets.file", 300);
			const line = raw.line === undefined || raw.line === null ? null : raw.line;
			if (line !== null && (!Number.isInteger(line) || (line as number) < 0 || (line as number) > 10_000_000)) throw new Invalid("secrets.line");
			findings.push({
				kind: "secret",
				fingerprint: codeFindingFingerprint("secret", app, ruleId, "", file, line === null ? "" : String(line)),
				ruleId,
				aliases: [],
				packageName: null,
				packageVersion: null,
				fixedVersion: null,
				ecosystem: str(raw.category, "secrets.category", 80, { optional: true }),
				purl: null,
				severity: severity(raw.severity, "secrets.severity"),
				cvss: null,
				title: str(raw.title, "secrets.title", 300, { optional: true }) ?? ruleId,
				cwe: [],
				publishedAt: null,
				file,
				line: line as number | null,
				resolution: null,
				aiComponent: false,
			});
		}

		// Absent in payloads from CLIs before the code scanner, or with --no-code.
		const codeFindings = body.codeFindings === undefined || body.codeFindings === null ? [] : list(body.codeFindings, "codeFindings", CODE_SCAN_LIMITS.codeFindings);
		for (const raw of codeFindings) {
			if (!isObject(raw)) throw new Invalid("codeFindings");
			const ruleId = req(raw.rule, "codeFindings.rule", 80, CODE_RULE_ID);
			const file = req(raw.file, "codeFindings.file", 300);
			// A path inside the scanned directory, never one that names the machine.
			if (file.startsWith("/") || /^[A-Za-z]:/.test(file) || file.split("/").includes("..")) throw new Invalid("codeFindings.file");
			const line = raw.line;
			if (!Number.isInteger(line) || (line as number) < 1 || (line as number) > 10_000_000) throw new Invalid("codeFindings.line");
			const hash = req(raw.fingerprint, "codeFindings.fingerprint", 32, /^[0-9a-f]{32}$/);
			const kind = isCostRule(ruleId) ? "cost" : "code";
			findings.push({
				kind,
				fingerprint: codeFindingFingerprint(kind, app, ruleId, "", file, hash),
				ruleId,
				aliases: [],
				packageName: null,
				packageVersion: null,
				fixedVersion: null,
				ecosystem: null,
				purl: null,
				severity: severity(raw.severity, "codeFindings.severity"),
				cvss: null,
				title: req(raw.title, "codeFindings.title", 300),
				cwe: strings(raw.cwe, "codeFindings.cwe", 10, 20),
				publishedAt: null,
				file,
				line: line as number,
				resolution: null,
				// Rules about AI code (ai.*, py.ai.*) count as findings in AI components.
				aiComponent: kind === "code" && /(^|\.)ai\./.test(ruleId),
			});
		}

		return {
			ok: true,
			scan: {
				app,
				targetType,
				targetName,
				commit: commit ? commit.toLowerCase() : null,
				branch,
				scanner: "trivy",
				scannerVersion,
				truncated: bool(body.truncated, "truncated"),
				components,
				findings,
				// Where it runs only means something for an image.
				runtime: targetType === "image" ? runtimeOf(body.runtime) : null,
			},
		};
	} catch (err) {
		if (err instanceof Invalid) return { ok: false, reason: err.message };
		throw err;
	}
}
