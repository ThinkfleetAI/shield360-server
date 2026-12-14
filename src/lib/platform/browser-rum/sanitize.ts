import {
	BROWSER_KEY_ATTRIBUTE,
	BROWSER_SOURCE_ATTRIBUTE,
	BROWSER_SOURCE_VALUE,
	EVENT_ERROR,
	EVENT_REPLAY,
	EVENT_WEB_VITAL,
	SPAN_PAGE_LOAD,
	SPAN_PAGE_VIEW,
	SPAN_ROUTE_CHANGE,
	isVital,
} from "./shared";

// SHIELD: browser monitoring (RUM) — what the ingest keeps of a browser's
// export, whatever the page sent. A browser key is public, so anything a page
// could put in a request is treated as untrusted:
//
//   resource    rebuilt from a short list (service, version, environment, SDK,
//               coarse browser family), marked shield360.source=browser and
//               tagged with the key's id. Nothing else survives.
//   spans       page loads, route changes, page view summaries and HTTP
//               client spans only; an allow-list of attributes; no events,
//               links or status text.
//   identity    SHIELD: web analytics — consent.analytics and consent.source on
//               every record; visitor.id (a UUID) and browser.fingerprint
//               (short hex) only on a record that says consent.analytics=true,
//               dropped otherwise whatever the page sent.
//   engagement  engaged time and scroll depth in range, sections rebuilt
//               from names of letters, digits, "_", "." and "-" (at most 40
//               characters, 50 sections), the referrer as an http(s) origin
//               only, UTM values capped at 100 characters and dropped when
//               they hold an "@" or a control character.
//   logs        Web Vitals and JavaScript errors only. Session replay records
//               are dropped: replay is not offered yet, and when it is it
//               will be an opt-in under Data retention (mayStoreReplay).
//   URLs        query strings removed except the key's allowed parameters,
//               fragments and credentials removed, id-like path segments
//               masked as ":id" — the SDK does the same; this is the check.
//   text        error messages and stacks: URLs cleaned as above, email
//               addresses and long numbers masked, lengths capped.
//   time        records stamped more than a week ago or a day ahead dropped.
//
// The tenant's Data retention setting then applies as for any telemetry
// (ingestOtlp → applyContentPolicy), and enrichment scrubs secrets.

type Obj = Record<string, unknown>;
type KV = { key: string; value: Obj };

export type BrowserPolicy = { keyId: string; queryParams: readonly string[]; now?: number };
export type SanitizeSummary = { kept: number; dropped: number };

export const MAX_ITEMS = 500;
export const MAX_VALUE = 2048;
export const MAX_MESSAGE = 1000;
export const MAX_STACK = 8000;
const PAST_MS = 7 * 86_400_000;
const FUTURE_MS = 86_400_000;
const MASK = ":id";

// ---------------------------------------------------------------------------
// URLs and text.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBER = /^\d+$/;
const LONG_HEX = /^[0-9a-f]{12,}$/i;
const TOKEN = /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_-]{20,}$/;

function maskSegment(segment: string): string {
	if (!segment) return segment;
	let decoded = segment;
	try {
		decoded = decodeURIComponent(segment);
	} catch {
		// Keep the raw segment.
	}
	return NUMBER.test(decoded) || UUID.test(decoded) || LONG_HEX.test(decoded) || TOKEN.test(decoded) || decoded.includes("@") ? MASK : segment;
}

/** A path (with an optional "#/route") with id-like segments masked and no query. */
export function maskPath(path: string): string {
	const [main, hash] = path.split("#", 2);
	const clean = (p: string) => p.split("?")[0].split("/").map(maskSegment).join("/");
	const out = clean(main || "/") || "/";
	return hash !== undefined && hash.startsWith("/") ? `${out}#${clean(hash)}` : out;
}

/** A URL with only allowed query parameters, no fragment or credentials, ids masked; null when it is not http(s). */
export function cleanUrl(value: string, allow: readonly string[]): string | null {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return null;
	const kept = new URLSearchParams();
	url.searchParams.forEach((v, k) => {
		if (allow.includes(k)) kept.append(k, v);
	});
	const query = kept.toString();
	return `${url.protocol}//${url.host}${maskPath(url.pathname)}${query ? `?${query}` : ""}`;
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'`<>()[\]{}]+/g;
const POSITION = /((?::\d+){1,2})$/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const LONG_NUMBER = /\b\d{6,}\b/g;

/** Free text (a message or stack) made safe to keep. */
export function scrubText(text: string, allow: readonly string[], max: number): string {
	return text
		.replace(URL_IN_TEXT, (match) => {
			const position = POSITION.exec(match);
			const bare = position ? match.slice(0, -position[1].length) : match;
			return (cleanUrl(bare, allow) ?? "[url]") + (position ? position[1] : "");
		})
		.replace(EMAIL, "[email]")
		.replace(LONG_NUMBER, "[number]")
		.slice(0, max);
}

// ---------------------------------------------------------------------------
// Attribute values.

function scalar(value: unknown): string | number | boolean | undefined {
	if (!value || typeof value !== "object") return undefined;
	const v = value as Obj;
	if (typeof v.stringValue === "string") return v.stringValue;
	if (typeof v.boolValue === "boolean") return v.boolValue;
	if (typeof v.doubleValue === "number") return v.doubleValue;
	if (typeof v.intValue === "number" || typeof v.intValue === "string") {
		const n = Number(v.intValue);
		return Number.isFinite(n) ? n : undefined;
	}
	return undefined;
}

function attributeMap(list: unknown): Map<string, string | number | boolean> {
	const out = new Map<string, string | number | boolean>();
	if (!Array.isArray(list)) return out;
	for (const kv of list.slice(0, 256) as Obj[]) {
		if (typeof kv?.key !== "string") continue;
		const v = scalar(kv.value);
		if (v !== undefined) out.set(kv.key, v);
	}
	return out;
}

const str = (v: string): KV["value"] => ({ stringValue: v.slice(0, MAX_VALUE) });
const num = (v: number): KV["value"] => (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v });

type Rule = (value: string | number | boolean, policy: BrowserPolicy) => KV["value"] | null;

const text = (pattern?: RegExp, max = 256): Rule => (v) => (typeof v === "string" && v && (!pattern || pattern.test(v)) ? str(v.slice(0, max)) : null);
const number = (min = 0, max = 86_400_000): Rule => (v) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? num(v) : null);
const path: Rule = (v) => (typeof v === "string" && v.startsWith("/") ? str(maskPath(v).slice(0, 512)) : null);
const url: Rule = (v, p) => {
	const clean = typeof v === "string" ? cleanUrl(v, p.queryParams) : null;
	return clean ? str(clean) : null;
};
const oneOf = (values: readonly string[]): Rule => (v) => (typeof v === "string" && values.includes(v) ? str(v) : null);

const HEX32 = /^[0-9a-f]{32}$/;
const HEX16 = /^[0-9a-f]{16}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$/;

// SHIELD: web analytics — the consent-gated identifiers and acquisition.
const VISITOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FINGERPRINT = /^[0-9a-f]{8,32}$/;
export const MAX_SECTIONS = 50;
export const MAX_SECTION_NAME = 40;
export const MAX_UTM = 100;
const SECTION_NAME = /^[A-Za-z0-9_.-]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const lowerText = (pattern: RegExp): Rule => (v) => (typeof v === "string" && pattern.test(v.toLowerCase()) ? str(v.toLowerCase()) : null);
const bool: Rule = (v) => (typeof v === "boolean" ? { boolValue: v } : null);

/** "name:first_ms:engaged_ms,…" rebuilt from its valid entries only; null when none is. */
export function cleanSections(value: string): string | null {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const part of value.slice(0, 4096).split(",")) {
		if (out.length >= MAX_SECTIONS) break;
		const fields = part.split(":");
		if (fields.length !== 3) continue;
		const name = fields[0].replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, MAX_SECTION_NAME);
		const first = Number(fields[1]);
		const engaged = Number(fields[2]);
		if (!name || !SECTION_NAME.test(name) || seen.has(name)) continue;
		if (!/^\d{1,8}$/.test(fields[1]) || !/^\d{1,8}$/.test(fields[2]) || first > 86_400_000 || engaged > 86_400_000) continue;
		seen.add(name);
		out.push(`${name}:${first}:${engaged}`);
	}
	return out.length ? out.join(",") : null;
}

const sections: Rule = (v) => {
	const clean = typeof v === "string" ? cleanSections(v) : null;
	return clean ? str(clean) : null;
};

/** An http(s) origin and nothing more: no path, query or credentials. */
const origin: Rule = (v) => {
	if (typeof v !== "string" || v.length > 300) return null;
	try {
		const url = new URL(v);
		return (url.protocol === "https:" || url.protocol === "http:") && url.origin.length <= 255 ? str(url.origin) : null;
	} catch {
		return null;
	}
};

const utm: Rule = (v) => {
	if (typeof v !== "string") return null;
	const value = v.trim();
	if (!value || value.includes("@") || CONTROL.test(value)) return null;
	return str(value.slice(0, MAX_UTM));
};

const COMMON: Record<string, Rule> = {
	"session.id": text(HEX32),
	"browser.page_view.id": text(HEX16),
	"browser.page.path": path,
	// SHIELD: web analytics — consent, and the identifiers only it allows (withConsent).
	"consent.analytics": bool,
	"consent.source": text(/^[a-z][a-z0-9_-]{0,31}$/, 32),
	"visitor.id": lowerText(VISITOR_ID),
	"browser.fingerprint": lowerText(FINGERPRINT),
};

const CONSENTED = new Set(["visitor.id", "browser.fingerprint"]);

/** The identifiers that need consent are kept only on a record that carries consent.analytics=true. */
function withConsent(attrs: KV[]): KV[] {
	const consented = attrs.some((a) => a.key === "consent.analytics" && a.value.boolValue === true);
	return consented ? attrs : attrs.filter((a) => !CONSENTED.has(a.key));
}

const SPAN_RULES: Record<string, Rule> = {
	...COMMON,
	"browser.page_view.kind": oneOf(["page_load", "route_change"]),
	"browser.page.from_path": path,
	"browser.navigation.type": oneOf(["navigate", "reload", "back_forward", "prerender"]),
	"browser.timing.ttfb_ms": number(),
	"browser.timing.dom_interactive_ms": number(),
	"browser.timing.dom_content_loaded_ms": number(),
	"browser.timing.load_ms": number(),
	"browser.timing.transfer_bytes": number(0, 1e10),
	"url.full": url,
	"url.path": path,
	"url.scheme": oneOf(["http", "https"]),
	"server.address": text(HOST),
	"http.request.method": text(/^[A-Z]{3,16}$/),
	"http.response.status_code": number(100, 599),
	"browser.request.kind": oneOf(["fetch", "xhr"]),
	"error.type": text(/^[A-Za-z0-9_.-]{1,64}$/),
	// SHIELD: web analytics — the page view summary and the page load's acquisition.
	"browser.engagement.time_ms": number(0, 86_400_000),
	"browser.engagement.scroll_depth_pct": number(0, 100),
	"browser.sections": sections,
	"browser.sections.viewed": number(0, MAX_SECTIONS),
	"browser.referrer.origin": origin,
	"browser.utm.source": utm,
	"browser.utm.medium": utm,
	"browser.utm.campaign": utm,
	"browser.utm.term": utm,
	"browser.utm.content": utm,
};

const VITAL_RULES: Record<string, Rule> = {
	...COMMON,
	"web_vital.name": (v) => (isVital(v) ? str(v as string) : null),
	"web_vital.value": number(0, 600_000),
	"web_vital.rating": oneOf(["good", "needs-improvement", "poor"]),
};

const ERROR_RULES: Record<string, Rule> = {
	...COMMON,
	"exception.type": text(/^[A-Za-z0-9_$.:-]{1,200}$/, 200),
	"exception.message": (v, p) => (typeof v === "string" ? str(scrubText(v, p.queryParams, MAX_MESSAGE)) : null),
	"exception.stacktrace": (v, p) => (typeof v === "string" ? { stringValue: scrubText(v, p.queryParams, MAX_STACK) } : null),
	"browser.error.source": oneOf(["onerror", "unhandledrejection", "manual"]),
};

function applyRules(list: unknown, rules: Record<string, Rule>, policy: BrowserPolicy): KV[] {
	const out: KV[] = [];
	attributeMap(list).forEach((v, key) => {
		const rule = rules[key];
		if (!rule) return;
		const value = rule(v, policy);
		if (value) out.push({ key, value });
	});
	return rules === RESOURCE_RULES ? out : withConsent(out);
}

// ---------------------------------------------------------------------------
// The resource.

const SERVICE = /^[A-Za-z0-9][A-Za-z0-9._\-/ ]{0,127}$/;
const RESOURCE_RULES: Record<string, Rule> = {
	"service.name": text(SERVICE, 128),
	"service.version": text(/^[A-Za-z0-9._\-+/]{1,64}$/, 64),
	"deployment.environment": text(/^[A-Za-z0-9._-]{1,64}$/, 64),
	"telemetry.sdk.name": text(/^[A-Za-z0-9@/._-]{1,64}$/, 64),
	"telemetry.sdk.version": text(/^[A-Za-z0-9._+-]{1,32}$/, 32),
	"telemetry.sdk.language": oneOf(["webjs"]),
	"browser.name": oneOf(["chrome", "edge", "firefox", "safari", "opera", "other"]),
	"os.type": oneOf(["windows", "macos", "linux", "android", "ios", "other"]),
	"browser.mobile": (v) => (typeof v === "boolean" ? { boolValue: v } : null),
};

export const DEFAULT_BROWSER_SERVICE = "browser-app";

function resource(raw: unknown, policy: BrowserPolicy): Obj {
	const attrs = applyRules((raw as Obj | undefined)?.attributes, RESOURCE_RULES, policy);
	if (!attrs.some((a) => a.key === "service.name")) attrs.unshift({ key: "service.name", value: str(DEFAULT_BROWSER_SERVICE) });
	attrs.push({ key: BROWSER_SOURCE_ATTRIBUTE, value: str(BROWSER_SOURCE_VALUE) }, { key: BROWSER_KEY_ATTRIBUTE, value: str(policy.keyId) });
	return { attributes: attrs };
}

// ---------------------------------------------------------------------------
// Records.

/** Nanosecond timestamps inside the accepted window, as strings; null outside it. */
function stamp(value: unknown, now: number): string | null {
	if (typeof value !== "string" && typeof value !== "number") return null;
	const text = String(value);
	if (!/^\d{1,20}$/.test(text)) return null;
	const ms = Number(text.length > 6 ? text.slice(0, -6) : "0");
	if (!Number.isFinite(ms) || ms < now - PAST_MS || ms > now + FUTURE_MS) return null;
	return text;
}

const HTTP_SPAN = /^HTTP [A-Z]{3,16}$/;

function cleanSpan(span: Obj, policy: BrowserPolicy, now: number): Obj | null {
	const name = typeof span.name === "string" ? span.name : "";
	const isPage = name === SPAN_PAGE_LOAD || name === SPAN_ROUTE_CHANGE || name === SPAN_PAGE_VIEW;
	if (!isPage && !HTTP_SPAN.test(name)) return null;
	const traceId = typeof span.traceId === "string" ? span.traceId.toLowerCase() : "";
	const spanId = typeof span.spanId === "string" ? span.spanId.toLowerCase() : "";
	if (!HEX32.test(traceId) || !HEX16.test(spanId)) return null;
	const parent = typeof span.parentSpanId === "string" && HEX16.test(span.parentSpanId.toLowerCase()) ? span.parentSpanId.toLowerCase() : undefined;
	const start = stamp(span.startTimeUnixNano, now);
	const end = stamp(span.endTimeUnixNano, now);
	if (!start || !end || BigInt(end) < BigInt(start)) return null;
	const status = span.status as Obj | undefined;
	const code = status && (status.code === 2 || status.code === "STATUS_CODE_ERROR") ? 2 : 0;
	return {
		traceId,
		spanId,
		...(parent ? { parentSpanId: parent } : {}),
		name,
		kind: isPage ? 1 : 3,
		startTimeUnixNano: start,
		endTimeUnixNano: end,
		attributes: applyRules(span.attributes, SPAN_RULES, policy),
		...(code ? { status: { code } } : {}),
	};
}

/**
 * SHIELD: session replay — the extension point. Replay is not offered yet;
 * when it is, this reads the organization's opt-in under Data retention.
 */
export function mayStoreReplay(): boolean {
	return false;
}

function cleanLog(record: Obj, policy: BrowserPolicy, now: number): Obj | null {
	const attrs = attributeMap(record.attributes);
	const event = typeof record.eventName === "string" && record.eventName ? record.eventName : String(attrs.get("event.name") ?? "");
	if (event === EVENT_REPLAY && !mayStoreReplay()) return null;
	if (event !== EVENT_WEB_VITAL && event !== EVENT_ERROR) return null;
	const time = stamp(record.timeUnixNano, now) ?? stamp(record.observedTimeUnixNano, now);
	if (!time) return null;
	const rules = event === EVENT_WEB_VITAL ? VITAL_RULES : ERROR_RULES;
	const cleaned = applyRules(record.attributes, rules, policy);
	if (event === EVENT_WEB_VITAL && (!cleaned.some((a) => a.key === "web_vital.name") || !cleaned.some((a) => a.key === "web_vital.value"))) return null;
	const traceId = typeof record.traceId === "string" && HEX32.test(record.traceId.toLowerCase()) ? record.traceId.toLowerCase() : undefined;
	const spanId = typeof record.spanId === "string" && HEX16.test(record.spanId.toLowerCase()) ? record.spanId.toLowerCase() : undefined;
	const message = cleaned.find((a) => a.key === "exception.message")?.value.stringValue;
	const isError = event === EVENT_ERROR;
	return {
		timeUnixNano: time,
		observedTimeUnixNano: String(BigInt(now) * BigInt(1_000_000)),
		severityNumber: isError ? 17 : 9,
		severityText: isError ? "ERROR" : "INFO",
		eventName: event,
		attributes: [{ key: "event.name", value: str(event) }, ...cleaned],
		...(isError && typeof message === "string" ? { body: { stringValue: message } } : {}),
		...(traceId ? { traceId } : {}),
		...(spanId ? { spanId } : {}),
	};
}

/**
 * Rewrites a decoded OTLP/JSON export from a browser in place, keeping only
 * what the rules above allow. At most MAX_ITEMS records are kept per request.
 */
export function sanitizeBrowserRequest(signal: "traces" | "logs", request: Obj, policy: BrowserPolicy): SanitizeSummary {
	const now = policy.now ?? Date.now();
	const listKey = signal === "traces" ? "resourceSpans" : "resourceLogs";
	const scopeKey = signal === "traces" ? "scopeSpans" : "scopeLogs";
	const itemKey = signal === "traces" ? "spans" : "logRecords";
	const entries = Array.isArray(request[listKey]) ? (request[listKey] as Obj[]) : [];
	let kept = 0;
	let dropped = 0;
	const out: Obj[] = [];
	for (const entry of entries) {
		const items: Obj[] = [];
		for (const scope of Array.isArray(entry?.[scopeKey]) ? (entry[scopeKey] as Obj[]) : []) {
			for (const item of Array.isArray(scope?.[itemKey]) ? (scope[itemKey] as Obj[]) : []) {
				const clean = kept < MAX_ITEMS && item && typeof item === "object" ? (signal === "traces" ? cleanSpan(item, policy, now) : cleanLog(item, policy, now)) : null;
				if (clean) {
					items.push(clean);
					kept += 1;
				} else {
					dropped += 1;
				}
			}
		}
		if (items.length) out.push({ resource: resource(entry?.resource, policy), [scopeKey]: [{ scope: { name: "@shield360/web" }, [itemKey]: items }] });
	}
	for (const key of Object.keys(request)) delete request[key];
	request[listKey] = out;
	return { kept, dropped };
}
