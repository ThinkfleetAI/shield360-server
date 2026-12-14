// SHIELD: uploads — upload protection settings, as the console edits them and
// the signed config carries them (sdk/rasp/README.md "Uploads", "Upload policy
// and deep scan"). Pure and client-safe: the settings route, the signed
// config, the Uploads page and their tests read the same checks.
//
// An environment row (app "") holds the defaults; an app row holds only what
// that app overrides. Deep scan runs where the app runs: Shield360 never
// receives a file, only a hash when hash reputation is on.

import getMessage from "@/constants/messages";
import { compileSignatures, type UploadSignatureError } from "@/lib/security/rasp/upload-signatures";

export const UPLOAD_KINDS = ["image", "document", "text", "archive", "media", "executable", "script", "html", "svg", "other"] as const;
export const UPLOAD_TYPES = [
	"jpeg", "png", "gif", "webp", "bmp", "ico", "tiff", "svg", "pdf", "docx", "xlsx", "pptx", "ole2", "text", "html",
	"zip", "gzip", "bzip2", "xz", "7z", "rar", "tar", "mp4", "webm", "mp3", "wav", "ogg",
	"elf", "pe", "macho", "java_class", "wasm", "jar", "war", "php", "jsp_asp", "shebang", "unknown",
] as const; // prettier-ignore
export const UPLOAD_MODES = ["off", "monitor", "block"] as const;
export type UploadMode = (typeof UPLOAD_MODES)[number];
export const REPUTATION_PROVIDERS = ["virustotal", "malwarebazaar"] as const;
export type ReputationProvider = (typeof REPUTATION_PROVIDERS)[number];

export const UPLOAD_LIMITS = { routes: 64, allow: 64, servedDirs: 32, trusted: 1000, path: 512, route: 256, maxBytes: 2 ** 40, timeoutMin: 100, timeoutMax: 60_000, timeoutDefault: 5000 } as const;

export type DeepScanSettings = {
	mode?: UploadMode;
	scan?: "sync" | "async";
	timeoutMs?: number;
	failMode?: "open" | "closed";
	/** `unix:/abs/path` or `tcp:host:port`: the customer's own clamd. null: no ClamAV (explicitly, overriding the environment). */
	clamav?: string | null;
	/** Ask the platform about each file's hash (only when the environment configured a provider). */
	reputation?: boolean;
};

export type UploadRoutePolicy = {
	route: string;
	allow?: string[];
	maxBytes?: number;
	mode?: UploadMode;
	deepScan?: UploadMode;
	scan?: "sync" | "async";
	timeoutMs?: number;
	failMode?: "open" | "closed";
};

/** One row's settings: every field optional (an app row inherits what it leaves out). */
export type UploadSettings = {
	maxBytes?: number | null;
	allow?: string[];
	servedDirs?: string[];
	trusted?: string[];
	/** The organization's own signatures (environment row only), in the SDKs' format. */
	rules?: unknown[];
	deepScan?: DeepScanSettings;
	routes?: UploadRoutePolicy[];
};

/** What the SDKs are sent (the signed config's `uploads`). */
export type SignedUploads = {
	maxBytes?: number;
	allow: string[];
	servedDirs: string[];
	trusted: string[];
	rules: unknown[];
	deepScan: { mode: UploadMode; scan: "sync" | "async"; timeoutMs: number; failMode: "open" | "closed"; clamav?: { address: string }; reputation?: true; testId?: string };
	routes: UploadRoutePolicy[];
};

export type UploadSettingsError = { code: string; detail?: string };
export type ParsedUploadSettings = { ok: true; settings: UploadSettings } | { ok: false; error: UploadSettingsError };

const ALLOWED = new Set<string>([...UPLOAD_KINDS, ...UPLOAD_TYPES]);
const SHA = /^[0-9a-f]{64}$/;
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const PARENT = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const ROUTE = /^\/[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x5b\x5d-\x7e]*$/;
const TCP = /^tcp:([A-Za-z0-9.-]{1,253}|\[[0-9a-fA-F:.]{2,45}\]):(\d{1,5})$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isMode = (v: unknown): v is UploadMode => typeof v === "string" && (UPLOAD_MODES as readonly string[]).includes(v);

/** A clamd address the SDKs accept: `unix:` and an absolute path, or `tcp:host:port`. */
export function isClamAddress(v: unknown): v is string {
	if (typeof v !== "string" || v.length > UPLOAD_LIMITS.path || CONTROL.test(v)) return false;
	if (v.startsWith("unix:")) return v.slice(5).startsWith("/") && !PARENT.test(v.slice(5));
	const m = TCP.exec(v);
	return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 65535;
}

function list(raw: unknown, max: number, keep: (s: string) => boolean, code: string): string[] | UploadSettingsError {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.length > max) return { code };
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string") return { code };
		const v = item.trim();
		if (!v) continue;
		if (!keep(v)) return { code, detail: v.slice(0, 80) };
		if (!out.includes(v)) out.push(v);
	}
	return out;
}

const isErr = (v: unknown): v is UploadSettingsError => isObject(v) && typeof v.code === "string" && !Array.isArray(v);

function timeout(v: unknown): number | undefined | null {
	if (v === undefined) return undefined;
	return typeof v === "number" && Number.isInteger(v) && v >= UPLOAD_LIMITS.timeoutMin && v <= UPLOAD_LIMITS.timeoutMax ? v : null;
}

function maxBytes(v: unknown): number | undefined | null {
	if (v === undefined) return undefined;
	return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= UPLOAD_LIMITS.maxBytes ? v : null;
}

function parseDeep(raw: unknown): DeepScanSettings | UploadSettingsError {
	if (raw === undefined) return {};
	if (!isObject(raw)) return { code: "deep_scan" };
	const out: DeepScanSettings = {};
	if (raw.mode !== undefined) {
		if (!isMode(raw.mode)) return { code: "deep_scan_mode" };
		out.mode = raw.mode;
	}
	if (raw.scan !== undefined) {
		if (raw.scan !== "sync" && raw.scan !== "async") return { code: "deep_scan_timing" };
		out.scan = raw.scan;
	}
	const t = timeout(raw.timeoutMs);
	if (t === null) return { code: "timeout" };
	if (t !== undefined) out.timeoutMs = t;
	if (raw.failMode !== undefined) {
		if (raw.failMode !== "open" && raw.failMode !== "closed") return { code: "fail_mode" };
		out.failMode = raw.failMode;
	}
	if (raw.clamav !== undefined) {
		if (raw.clamav !== null && raw.clamav !== "" && !isClamAddress(raw.clamav)) return { code: "clamav" };
		out.clamav = raw.clamav === "" ? null : (raw.clamav as string | null);
	}
	if (raw.reputation !== undefined) {
		if (typeof raw.reputation !== "boolean") return { code: "reputation" };
		out.reputation = raw.reputation;
	}
	return out;
}

function parseRoute(raw: unknown, i: number): UploadRoutePolicy | UploadSettingsError {
	const code = "route";
	const detail = String(i + 1);
	if (!isObject(raw) || typeof raw.route !== "string") return { code, detail };
	const route = raw.route.trim();
	if (!route || route.length > UPLOAD_LIMITS.route || !ROUTE.test(route)) return { code, detail };
	const out: UploadRoutePolicy = { route };
	if (raw.allow !== undefined) {
		const allow = list(raw.allow, UPLOAD_LIMITS.allow, (s) => ALLOWED.has(s), "allow");
		if (isErr(allow)) return allow;
		out.allow = allow;
	}
	const mb = maxBytes(raw.maxBytes);
	if (mb === null) return { code: "max_bytes", detail };
	if (mb !== undefined) out.maxBytes = mb;
	for (const k of ["mode", "deepScan"] as const) {
		if (raw[k] === undefined) continue;
		if (!isMode(raw[k])) return { code: "route_mode", detail };
		out[k] = raw[k] as UploadMode;
	}
	if (raw.scan !== undefined) {
		if (raw.scan !== "sync" && raw.scan !== "async") return { code: "deep_scan_timing", detail };
		out.scan = raw.scan;
	}
	const t = timeout(raw.timeoutMs);
	if (t === null) return { code: "timeout", detail };
	if (t !== undefined) out.timeoutMs = t;
	if (raw.failMode !== undefined) {
		if (raw.failMode !== "open" && raw.failMode !== "closed") return { code: "fail_mode", detail };
		out.failMode = raw.failMode;
	}
	return out;
}

/** Signature errors in the words the console shows (the first error only). */
export function signatureErrorCode(e: UploadSignatureError): UploadSettingsError {
	return { code: `signature_${e.code}`, detail: e.rule !== undefined ? String(e.rule + 1) : e.string };
}

/**
 * The settings a request asks for, checked. `environment`: the environment
 * row (own signatures are allowed only there). Unknown keys are refused.
 */
export function parseUploadSettings(raw: unknown, environment: boolean): ParsedUploadSettings {
	if (!isObject(raw)) return { ok: false, error: { code: "shape" } };
	const known = new Set(["maxBytes", "allow", "servedDirs", "trusted", "rules", "deepScan", "routes"]);
	for (const k of Object.keys(raw)) if (!known.has(k)) return { ok: false, error: { code: "unknown_field", detail: k.slice(0, 40) } };
	const out: UploadSettings = {};
	if (raw.maxBytes !== undefined) {
		if (raw.maxBytes === null) out.maxBytes = null;
		else {
			const mb = maxBytes(raw.maxBytes);
			if (mb === null || mb === undefined) return { ok: false, error: { code: "max_bytes" } };
			out.maxBytes = mb;
		}
	}
	if (raw.allow !== undefined) {
		const allow = list(raw.allow, UPLOAD_LIMITS.allow, (s) => ALLOWED.has(s), "allow");
		if (isErr(allow)) return { ok: false, error: allow };
		out.allow = allow;
	}
	if (raw.servedDirs !== undefined) {
		const dirs = list(raw.servedDirs, UPLOAD_LIMITS.servedDirs, (s) => s.length <= UPLOAD_LIMITS.path && ABSOLUTE.test(s) && !CONTROL.test(s) && !PARENT.test(s), "served_dir");
		if (isErr(dirs)) return { ok: false, error: dirs };
		out.servedDirs = dirs;
	}
	if (raw.trusted !== undefined) {
		const t = list(Array.isArray(raw.trusted) ? raw.trusted.map((x) => (typeof x === "string" ? x.toLowerCase() : x)) : raw.trusted, UPLOAD_LIMITS.trusted, (s) => SHA.test(s), "trusted");
		if (isErr(t)) return { ok: false, error: t };
		out.trusted = t;
	}
	if (raw.rules !== undefined) {
		if (!environment) return { ok: false, error: { code: "rules_environment_only" } };
		const c = compileSignatures(raw.rules);
		if (c.errors.length) return { ok: false, error: signatureErrorCode(c.errors[0]) };
		out.rules = raw.rules as unknown[];
	}
	if (raw.deepScan !== undefined) {
		const d = parseDeep(raw.deepScan);
		if (isErr(d)) return { ok: false, error: d };
		out.deepScan = d;
	}
	if (raw.routes !== undefined) {
		if (!Array.isArray(raw.routes) || raw.routes.length > UPLOAD_LIMITS.routes) return { ok: false, error: { code: "routes" } };
		const routes: UploadRoutePolicy[] = [];
		for (const [i, r] of raw.routes.entries()) {
			const p = parseRoute(r, i);
			if (isErr(p)) return { ok: false, error: p };
			if (routes.some((x) => x.route === p.route)) return { ok: false, error: { code: "route_duplicate", detail: p.route } };
			routes.push(p);
		}
		out.routes = routes;
	}
	return { ok: true, settings: out };
}

/** A stored value as settings; anything no longer valid is dropped (never thrown). */
export function storedUploadSettings(raw: unknown, environment: boolean): UploadSettings {
	if (!isObject(raw)) return {};
	const out: UploadSettings = {};
	for (const key of ["maxBytes", "allow", "servedDirs", "trusted", "rules", "deepScan", "routes"] as const) {
		if (raw[key] === undefined) continue;
		const one = parseUploadSettings({ [key]: raw[key] }, environment);
		if (one.ok) Object.assign(out, one.settings);
	}
	return out;
}

/** The app's settings over the environment's: field by field (deep scan field by field too); the app's routes first. */
export function mergeUploadSettings(env: UploadSettings, app: UploadSettings | null): UploadSettings {
	if (!app) return env;
	const routes = [...(app.routes ?? []), ...(env.routes ?? []).filter((r) => !(app.routes ?? []).some((a) => a.route === r.route))].slice(0, UPLOAD_LIMITS.routes);
	return {
		...env,
		...app,
		...(env.trusted || app.trusted ? { trusted: Array.from(new Set([...(env.trusted ?? []), ...(app.trusted ?? [])])).slice(0, UPLOAD_LIMITS.trusted) } : {}),
		rules: env.rules,
		deepScan: { ...(env.deepScan ?? {}), ...(app.deepScan ?? {}) },
		routes,
	};
}

/**
 * The signed config's `uploads` block. `reputationReady`: the environment has
 * a provider and key, so `reputation: true` means something.
 */
export function signedUploads(s: UploadSettings, opts: { reputationReady: boolean; testId?: string | null }): SignedUploads {
	const d = s.deepScan ?? {};
	return {
		...(typeof s.maxBytes === "number" ? { maxBytes: s.maxBytes } : {}),
		allow: s.allow ?? [],
		servedDirs: s.servedDirs ?? [],
		trusted: s.trusted ?? [],
		rules: s.rules ?? [],
		deepScan: {
			mode: d.mode ?? "off",
			scan: d.scan ?? "sync",
			timeoutMs: d.timeoutMs ?? UPLOAD_LIMITS.timeoutDefault,
			failMode: d.failMode ?? "open",
			...(d.clamav ? { clamav: { address: d.clamav } } : {}),
			...(d.reputation && opts.reputationReady ? { reputation: true as const } : {}),
			...(opts.testId ? { testId: opts.testId } : {}),
		},
		routes: s.routes ?? [],
	};
}

// ---- plain words ----------------------------------------------------------------

export type UploadEventRow = {
	app: string;
	route: string;
	method: string;
	attack: string;
	rule: string;
	decision: string;
	type: string;
	kind: string;
	ext: string;
	size: number;
	sha256: string;
	/** SHIELD: drill-down — every distinct file hash in the group (at most 10), so one opens the uploads of that file. */
	sha256s?: string[];
	signature: string;
	engine: string;
	dest: string;
	action: string;
	count: number;
	lastSeen: string;
	eventId: string;
};

/** The file in a few words: "PHP script", "zip archive". */
export const uploadTypeWords = (type: string) => getMessage().UPLOADS_TYPE_WORDS[type] ?? getMessage().UPLOADS_TYPE_FALLBACK(type);

/**
 * What happened, in one sentence: "Web shell (php.eval_request) in a PHP
 * script disguised as a .jpg file: blocked on /api/avatar." Never a file name
 * (events never carry one), only its extension.
 */
export function uploadReason(e: Pick<UploadEventRow, "attack" | "rule" | "decision" | "type" | "ext" | "signature" | "dest" | "action" | "route">): string {
	const m = getMessage();
	const what = uploadTypeWords(e.type);
	const disguised = e.ext && e.type && !["text", "unknown", ""].includes(e.type) && !(EXPECTED_EXT[e.type] ?? []).includes(e.ext);
	const disguise = disguised ? m.UPLOADS_DISGUISE(e.ext) : e.ext ? m.UPLOADS_EXT(e.ext) : "";
	const done = e.action === "quarantined" ? m.UPLOADS_DONE_QUARANTINED : e.decision === "blocked" ? m.UPLOADS_DONE_BLOCKED : m.UPLOADS_DONE_MONITORED;
	const parts = { what, disguise, signature: e.signature, dest: e.dest };
	const reason = m.UPLOADS_REASONS[e.rule]?.(parts) ?? m.UPLOADS_REASON_FALLBACK(e.rule, what);
	return m.UPLOADS_REASON_SENTENCE(reason, done, e.route ? m.UPLOADS_ON_ROUTE(e.route) : "");
}

/** The extensions a real type normally carries (a .jpg that is a JPEG is not "disguised"). */
const EXPECTED_EXT: Record<string, string[]> = {
	jpeg: ["jpg", "jpeg", "jpe"], png: ["png"], gif: ["gif"], webp: ["webp"], pdf: ["pdf"], zip: ["zip"], gzip: ["gz", "tgz"], tar: ["tar"],
	docx: ["docx"], xlsx: ["xlsx"], pptx: ["pptx"], ole2: ["doc", "xls", "ppt", "msi"], svg: ["svg"], html: ["html", "htm"],
	php: ["php", "phtml", "php5", "php7"], jsp_asp: ["jsp", "jspx", "asp", "aspx"], shebang: ["sh", "bash", "py", "pl", "rb"],
	elf: [], pe: ["exe", "dll"], macho: [], java_class: ["class"], jar: ["jar"], war: ["war"],
}; // prettier-ignore

// ---- scanner status ------------------------------------------------------------------

export type ScannerStatusRow = { app: string; engine: string; status: string; failMode: string; since: string; failures: number; testId: string | null; reportedAt: string };

function sinceWords(iso: string, now: number): string {
	const m = getMessage();
	const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
	if (min < 1) return m.UPLOADS_STATUS_SINCE_NOW;
	if (min < 120) return m.UPLOADS_STATUS_SINCE_MIN(min);
	return m.UPLOADS_STATUS_SINCE_H(Math.round(min / 60));
}

/**
 * A scanner's status in one sentence, with the fix: "ClamAV unreachable for
 * 10 min on payments-api — uploads are being allowed (fail-open)".
 */
export function scannerSentence(s: ScannerStatusRow, now = Date.now()): { tone: "ok" | "warn" | "danger"; text: string; fix?: string } {
	const m = getMessage();
	const engine = m.UPLOADS_ENGINE_WORDS[s.engine] ?? s.engine;
	if (s.status === "ok") return { tone: "ok", text: m.UPLOADS_STATUS_OK(engine, s.app) };
	const open = s.failMode !== "closed";
	const text = m.UPLOADS_STATUS_DOWN(engine, m.UPLOADS_STATUS_WORDS[s.status] ?? s.status, sinceWords(s.since, now), s.app, open);
	return { tone: open ? "warn" : "danger", text, fix: s.engine === "clamav" ? m.UPLOADS_STATUS_FIX_CLAMAV : m.UPLOADS_STATUS_FIX_REPUTATION };
}
