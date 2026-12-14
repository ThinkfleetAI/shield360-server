// SHIELD: sandbox policy — what agent sandboxes (NVIDIA OpenShell today) may
// reach and read, as two enforcement policy settings. Pure: no database, no
// Node-only imports; the policy screen validates with it and the server
// validates again on every write.
//
//   sandboxEgress  SandboxEgressRule[]  hosts and ports a sandbox may reach,
//                                       optionally narrowed to methods and
//                                       paths, with deny rules and binaries
//   sandboxPaths   { readOnly, readWrite } directories a sandbox may read or
//                                       write beyond the base system paths
//
// Both live in the organisation's enforcement policy (an environment may
// override either), so a change is versioned, approved and frozen like every
// other enforcement change. Nothing here is a credential: an egress rule
// names hosts, never keys; credentials stay with the sandbox's own broker.
//
// Everything a sandbox does not list is denied. A stored entry that no longer
// validates is dropped whole — its allow and its deny rules together — which
// can only take reach away.

export const SANDBOX_EGRESS_KEY = "sandboxEgress";
export const SANDBOX_PATHS_KEY = "sandboxPaths";

export const EGRESS_MODES = ["block", "warn"] as const;
/** block: requests outside the rule are refused; warn: they are logged and allowed. */
export type EgressMode = (typeof EGRESS_MODES)[number];

export const EGRESS_ACCESS = ["read-only", "read-write", "full"] as const;
export type EgressAccess = (typeof EGRESS_ACCESS)[number];

export const EGRESS_PROTOCOLS = ["rest", "tcp"] as const;
export type EgressProtocol = (typeof EGRESS_PROTOCOLS)[number];

export const EGRESS_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "*"] as const;
export type EgressMethod = (typeof EGRESS_METHODS)[number];

export type EgressRequestRule = { method: EgressMethod; path: string };

export type SandboxEgressRule = {
	/** Unique within the list: lower-case letters, digits, - and _. */
	name: string;
	hosts: string[];
	ports: number[];
	/** rest: HTTP requests are inspected; tcp: the connection only. */
	protocol: EgressProtocol;
	/** A preset, or explicit `allow` rules, never both (rest only). */
	access?: EgressAccess;
	allow?: EgressRequestRule[];
	/** Refused even when an allow covers them (rest only). */
	deny?: EgressRequestRule[];
	/** Executables that may connect; empty means every one. */
	binaries: string[];
	mode: EgressMode;
};

export type SandboxPaths = { readOnly: string[]; readWrite: string[] };

export const MAX_EGRESS_RULES = 50;
export const MAX_EGRESS_HOSTS = 20;
export const MAX_EGRESS_PORTS = 10;
export const MAX_EGRESS_REQUEST_RULES = 50;
export const MAX_EGRESS_BINARIES = 20;
export const MAX_SANDBOX_PATHS = 64;
const MAX_PATH_LENGTH = 512;
const MAX_FS_PATH = 4096;

/** Every binary: what a rule names when it names none. */
export const ANY_BINARY = "/**";

/**
 * Ports a sandbox can never reach, whatever a rule says (OpenShell refuses
 * cluster control-plane ports). A rule naming one would only mislead.
 */
export const BLOCKED_PORTS: ReadonlySet<number> = new Set([2379, 2380, 6443, 10250, 10255]);

export type EgressErrorReason =
	| "not_list"
	| "too_many"
	| "invalid_entry"
	| "invalid_name"
	| "duplicate_name"
	| "invalid_host"
	| "always_blocked_host"
	| "invalid_port"
	| "blocked_port"
	| "invalid_protocol"
	| "access_and_allow"
	| "tcp_with_requests"
	| "invalid_access"
	| "invalid_method"
	| "invalid_path"
	| "invalid_binary"
	| "invalid_mode";

export type PathsErrorReason = "not_object" | "not_list" | "too_many" | "invalid_path" | "root" | "credential_store" | "control_socket";

const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const LABEL = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME = new RegExp(`^${LABEL}(\\.${LABEL})+$`);
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const REQUEST_PATH = /^(\*\*|\/[A-Za-z0-9._~!$&'()+,;=:@%/*{}-]*)$/;
const BINARY_PATH = /^\/[A-Za-z0-9._+@/*-]*$/;
const FS_PATH = /^\/[A-Za-z0-9._+@/-]*$/;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * A destination OpenShell never lets a sandbox reach (loopback, link-local,
 * the cloud metadata address): naming one would only mislead.
 */
function alwaysBlocked(host: string): boolean {
	if (host === "localhost" || host.endsWith(".localhost")) return true;
	if (!IPV4.test(host)) return false;
	const [a, b] = host.split(".").map(Number);
	return a === 127 || a === 0 || (a === 169 && b === 254);
}

/**
 * One host as a rule may name it: a DNS name, `*.name` (one label) or
 * `**.name` (any number of labels) over at least two labels, or an IPv4
 * address. Lower-cased; "" when it is none of those.
 */
export function normaliseEgressHost(raw: unknown): { ok: true; host: string } | { ok: false; reason: "invalid_host" | "always_blocked_host" } {
	const host = typeof raw === "string" ? raw.trim().toLowerCase().replace(/\.$/, "") : "";
	if (!host || host.length > 253) return { ok: false, reason: "invalid_host" };
	if (IPV4.test(host)) return alwaysBlocked(host) ? { ok: false, reason: "always_blocked_host" } : { ok: true, host };
	const wildcard = host.startsWith("**.") ? 3 : host.startsWith("*.") ? 2 : 0;
	const base = host.slice(wildcard);
	if (alwaysBlocked(base)) return { ok: false, reason: "always_blocked_host" };
	if (!HOSTNAME.test(base)) return { ok: false, reason: "invalid_host" };
	return { ok: true, host };
}

function requestRules(value: unknown): [EgressErrorReason | null, EgressRequestRule[]] {
	if (value === undefined) return [null, []];
	if (!Array.isArray(value)) return ["not_list", []];
	if (value.length > MAX_EGRESS_REQUEST_RULES) return ["too_many", []];
	const out: EgressRequestRule[] = [];
	for (const item of value) {
		if (!isRecord(item)) return ["invalid_entry", []];
		const method = typeof item.method === "string" ? item.method.trim().toUpperCase() : "";
		if (!(EGRESS_METHODS as readonly string[]).includes(method)) return ["invalid_method", []];
		const path = typeof item.path === "string" ? item.path.trim() : "";
		if (!path || path.length > MAX_PATH_LENGTH || !REQUEST_PATH.test(path) || /(^|\/)\.\.?(\/|$)/.test(path)) return ["invalid_path", []];
		out.push({ method: method as EgressMethod, path });
	}
	return [null, out];
}

function binaryList(value: unknown): [EgressErrorReason | null, string[]] {
	if (value === undefined) return [null, []];
	if (!Array.isArray(value)) return ["not_list", []];
	if (value.length > MAX_EGRESS_BINARIES) return ["too_many", []];
	const out = new Set<string>();
	for (const raw of value) {
		const path = typeof raw === "string" ? raw.trim() : "";
		if (!path || path.length > MAX_PATH_LENGTH || !BINARY_PATH.test(path) || /(^|\/)\.\.?(\/|$)/.test(path)) return ["invalid_binary", []];
		out.add(path);
	}
	return [null, Array.from(out)];
}

/** One rule from a request. The error names what is wrong with it. */
export function parseEgressRule(input: unknown): { ok: true; rule: SandboxEgressRule } | { ok: false; reason: EgressErrorReason } {
	if (!isRecord(input)) return { ok: false, reason: "invalid_entry" };
	const name = typeof input.name === "string" ? input.name.trim() : "";
	if (!NAME.test(name)) return { ok: false, reason: "invalid_name" };

	if (!Array.isArray(input.hosts)) return { ok: false, reason: "not_list" };
	if (!input.hosts.length || input.hosts.length > MAX_EGRESS_HOSTS) return { ok: false, reason: input.hosts.length ? "too_many" : "invalid_host" };
	const hosts = new Set<string>();
	for (const raw of input.hosts) {
		const parsed = normaliseEgressHost(raw);
		if (!parsed.ok) return { ok: false, reason: parsed.reason };
		hosts.add(parsed.host);
	}

	const rawPorts = input.ports === undefined ? [443] : input.ports;
	if (!Array.isArray(rawPorts)) return { ok: false, reason: "not_list" };
	if (!rawPorts.length || rawPorts.length > MAX_EGRESS_PORTS) return { ok: false, reason: rawPorts.length ? "too_many" : "invalid_port" };
	const ports = new Set<number>();
	for (const port of rawPorts) {
		if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: "invalid_port" };
		if (BLOCKED_PORTS.has(port)) return { ok: false, reason: "blocked_port" };
		ports.add(port);
	}

	const protocol = input.protocol === undefined ? "rest" : input.protocol;
	if (!(EGRESS_PROTOCOLS as readonly unknown[]).includes(protocol)) return { ok: false, reason: "invalid_protocol" };

	const mode = input.mode === undefined ? "block" : input.mode;
	if (!(EGRESS_MODES as readonly unknown[]).includes(mode)) return { ok: false, reason: "invalid_mode" };

	const [allowErr, allow] = requestRules(input.allow);
	if (allowErr) return { ok: false, reason: allowErr };
	const [denyErr, deny] = requestRules(input.deny);
	if (denyErr) return { ok: false, reason: denyErr };
	const access = input.access;
	if (access !== undefined && !(EGRESS_ACCESS as readonly unknown[]).includes(access)) return { ok: false, reason: "invalid_access" };
	if (protocol === "tcp" && (access !== undefined || allow.length || deny.length)) return { ok: false, reason: "tcp_with_requests" };
	if (access !== undefined && allow.length) return { ok: false, reason: "access_and_allow" };

	const [binErr, binaries] = binaryList(input.binaries);
	if (binErr) return { ok: false, reason: binErr };

	const rule: SandboxEgressRule = {
		name,
		hosts: Array.from(hosts),
		ports: Array.from(ports),
		protocol: protocol as EgressProtocol,
		binaries,
		mode: mode as EgressMode,
	};
	if (protocol === "rest") {
		// Neither a preset nor allow rules: the whole API, as for a host listed alone.
		if (allow.length) rule.allow = allow;
		else rule.access = (access as EgressAccess | undefined) ?? "full";
		if (deny.length) rule.deny = deny;
	}
	return { ok: true, rule };
}

/** The rules from a request: every one valid and the names unique, or the first error with its index. */
export function parseSandboxEgress(
	input: unknown
): { ok: true; rules: SandboxEgressRule[] } | { ok: false; reason: EgressErrorReason; index?: number; name?: string } {
	if (!Array.isArray(input)) return { ok: false, reason: "not_list" };
	if (input.length > MAX_EGRESS_RULES) return { ok: false, reason: "too_many" };
	const rules: SandboxEgressRule[] = [];
	const names = new Set<string>();
	for (let index = 0; index < input.length; index++) {
		const parsed = parseEgressRule(input[index]);
		const name = isRecord(input[index]) && typeof input[index].name === "string" ? String(input[index].name).slice(0, 40) : undefined;
		if (!parsed.ok) return { ok: false, reason: parsed.reason, index, name };
		if (names.has(parsed.rule.name)) return { ok: false, reason: "duplicate_name", index, name: parsed.rule.name };
		names.add(parsed.rule.name);
		rules.push(parsed.rule);
	}
	return { ok: true, rules };
}

/** The rules as stored: an entry that no longer validates is dropped whole (it can only have allowed something). */
export function storedSandboxEgress(value: unknown): SandboxEgressRule[] {
	if (!Array.isArray(value)) return [];
	const out: SandboxEgressRule[] = [];
	const names = new Set<string>();
	for (const item of value.slice(0, MAX_EGRESS_RULES)) {
		const parsed = parseEgressRule(item);
		if (!parsed.ok || names.has(parsed.rule.name)) continue;
		names.add(parsed.rule.name);
		out.push(parsed.rule);
	}
	return out;
}

// ---------------------------------------------------------------- paths

/** Directory names that hold credentials; a path through one is refused. */
const CREDENTIAL_DIRS = new Set([".ssh", ".aws", ".gnupg", ".kube", ".azure", ".docker", ".password-store", ".vault-token"]);
/** Last segments that are credential files. Mirrors the guard's secret-path patterns. */
const CREDENTIAL_FILE = /^(\.env(\..+)?|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|jks|keystore|ppk)|credentials(\.json)?|\.(npmrc|pypirc|netrc|git-credentials|pgpass)|kubeconfig|.+\.tfvars|terraform\.tfstate(\.backup)?)$/;
/** Paths that hold every person's home, and so every credential store under them. */
const HOME_ROOTS = new Set(["/home", "/root", "/Users"]);
/** Container runtime and init sockets: reading one is taking over the host. */
const CONTROL_SOCKETS = /^\/(var\/)?run(\/|$)|docker\.sock$|containerd\.sock$/;

/** Why a sandbox path is refused, or null for one that may be granted. */
export function sandboxPathProblem(raw: unknown): PathsErrorReason | null {
	const path = typeof raw === "string" ? raw.trim() : "";
	if (path === "/") return "root";
	if (!path || path.length > MAX_FS_PATH || !FS_PATH.test(path) || /(^|\/)\.\.?(\/|$)/.test(path) || /\/\/|\/$/.test(path)) return "invalid_path";
	if (HOME_ROOTS.has(path)) return "credential_store";
	const segments = path.split("/").filter(Boolean);
	if (segments.some((s) => CREDENTIAL_DIRS.has(s))) return "credential_store";
	if (/\/\.config\/gcloud(\/|$)/.test(path)) return "credential_store";
	if (CREDENTIAL_FILE.test(segments[segments.length - 1] || "")) return "credential_store";
	if (CONTROL_SOCKETS.test(path)) return "control_socket";
	return null;
}

export function parseSandboxPaths(
	input: unknown
): { ok: true; paths: SandboxPaths } | { ok: false; reason: PathsErrorReason; path?: string } {
	if (!isRecord(input)) return { ok: false, reason: "not_object" };
	const out: SandboxPaths = { readOnly: [], readWrite: [] };
	for (const field of ["readOnly", "readWrite"] as const) {
		const value = input[field] === undefined ? [] : input[field];
		if (!Array.isArray(value)) return { ok: false, reason: "not_list" };
		if (value.length > MAX_SANDBOX_PATHS) return { ok: false, reason: "too_many" };
		const seen = new Set<string>();
		for (const raw of value) {
			const problem = sandboxPathProblem(raw);
			if (problem) return { ok: false, reason: problem, path: typeof raw === "string" ? raw.slice(0, 120) : undefined };
			seen.add(String(raw).trim());
		}
		out[field] = Array.from(seen);
	}
	for (const key of Object.keys(input)) if (key !== "readOnly" && key !== "readWrite") return { ok: false, reason: "not_object" };
	return { ok: true, paths: out };
}

/** The paths as stored: an entry that no longer validates is dropped (a path not granted is a path denied). */
export function storedSandboxPaths(value: unknown): SandboxPaths {
	const out: SandboxPaths = { readOnly: [], readWrite: [] };
	if (!isRecord(value)) return out;
	for (const field of ["readOnly", "readWrite"] as const) {
		const list = Array.isArray(value[field]) ? (value[field] as unknown[]) : [];
		out[field] = Array.from(new Set(list.slice(0, MAX_SANDBOX_PATHS).filter((p) => !sandboxPathProblem(p)).map((p) => String(p).trim())));
	}
	return out;
}

export const EMPTY_SANDBOX_PATHS: Readonly<SandboxPaths> = Object.freeze({ readOnly: [], readWrite: [] });
