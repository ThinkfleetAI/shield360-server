import { SPAN_PAGE_LOAD, SPAN_PAGE_VIEW, SPAN_ROUTE_CHANGE } from "@/lib/platform/browser-rum/shared";
import { clientIpFor, FINGERPRINT, ipIdentifier, linksOf, SESSION, UUID, type IpStorage } from "./identity";
import type { IdentifierKind } from "./shared";

// SHIELD: web analytics — page view rows and identity links from a browser
// export the ingest has already cleaned (browser-rum/sanitize.ts). Pure.
//
// Only page loads, route changes and browser.page_view summaries make rows;
// a request without them makes none, so nothing is stored for an
// environment that sends no browser data. The client's address comes from
// the request (never the payload) and is kept as data retention allows
// (identity.ts clientIpFor). The country comes from a header a trusted proxy
// in front of the app sets, when the deployment names one.

type Obj = Record<string, unknown>;
type Value = string | number | boolean;

export type PageViewRow = {
	database_config_id: string;
	project_id: string;
	started_at: number;
	page_view_id: string;
	record: "start" | "view";
	session_id: string;
	visitor_id: string | null;
	browser_fp: string | null;
	edge_fp: string | null;
	edge_sid: string | null;
	client_ip: string;
	client_network: string;
	country: string;
	device: string;
	browser: string;
	os: string;
	service: string;
	path: string;
	view_kind: string;
	referrer_origin: string;
	utm_source: string;
	utm_medium: string;
	utm_campaign: string;
	utm_term: string;
	utm_content: string;
	engaged_ms: number;
	scroll_depth: number;
	sections: string;
	sections_viewed: number;
	consent: number;
	consent_source: string;
	reported_at: number;
};

export type LinkRow = {
	database_config_id: string;
	project_id: string;
	day: string;
	a_kind: IdentifierKind;
	a_value: string;
	b_kind: IdentifierKind;
	b_value: string;
	confidence: string;
	first_seen: number;
	last_seen: number;
	hits: number;
};

export type ExtractContext = {
	databaseConfigId: string;
	projectId: string;
	/** The client's address as the request's trusted proxies report it. */
	address: string | null;
	ipStorage: IpStorage;
	country?: string | null;
};

const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);

function attrs(v: unknown): Map<string, Value> {
	const out = new Map<string, Value>();
	for (const kv of list(v)) {
		const value = kv?.value as Obj | undefined;
		if (typeof kv?.key !== "string" || !value) continue;
		if (typeof value.stringValue === "string") out.set(kv.key, value.stringValue);
		else if (typeof value.boolValue === "boolean") out.set(kv.key, value.boolValue);
		else if (typeof value.doubleValue === "number") out.set(kv.key, value.doubleValue);
		else if (value.intValue !== undefined && Number.isFinite(Number(value.intValue))) out.set(kv.key, Number(value.intValue));
	}
	return out;
}

const s = (m: Map<string, Value>, k: string): string => {
	const v = m.get(k);
	return typeof v === "string" ? v : "";
};
const n = (m: Map<string, Value>, k: string, max: number): number => {
	const v = m.get(k);
	return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : 0;
};
const ms = (nanos: unknown): number => {
	const text = typeof nanos === "string" || typeof nanos === "number" ? String(nanos) : "";
	return /^\d{7,20}$/.test(text) ? Number(text.slice(0, -6)) : 0;
};

const COUNTRY = /^[A-Z]{2}$/;

/** The device class from the resource's coarse families. */
export function deviceOf(mobile: Value | undefined, os: string): string {
	if (mobile === true) return "mobile";
	if (os === "android" || os === "ios") return "mobile";
	if (mobile === false || os) return "desktop";
	return "unknown";
}

/** Page view rows and identity links from a cleaned OTLP/JSON traces export. */
export function extractPageViews(request: Obj, ctx: ExtractContext): { views: PageViewRow[]; links: LinkRow[] } {
	const views: PageViewRow[] = [];
	const linkKeys = new Map<string, LinkRow>();
	const client = clientIpFor(ctx.address, ctx.ipStorage);
	const country = ctx.country && COUNTRY.test(ctx.country) ? ctx.country : "";
	for (const entry of list(request.resourceSpans)) {
		const res = attrs((entry?.resource as Obj | undefined)?.attributes);
		const os = s(res, "os.type");
		const base = { service: s(res, "service.name"), browser: s(res, "browser.name") || "other", os, device: deviceOf(res.get("browser.mobile"), os) };
		for (const scope of list(entry?.scopeSpans)) {
			for (const span of list(scope?.spans)) {
				const name = span?.name;
				if (name !== SPAN_PAGE_LOAD && name !== SPAN_ROUTE_CHANGE && name !== SPAN_PAGE_VIEW) continue;
				const a = attrs(span.attributes);
				const pageViewId = s(a, "browser.page_view.id");
				const session = s(a, "session.id");
				const path = s(a, "browser.page.path");
				const started = ms(span.startTimeUnixNano);
				const reported = ms(span.endTimeUnixNano) || started;
				if (!/^[0-9a-f]{16}$/.test(pageViewId) || !SESSION.test(session) || !path || !started) continue;
				const consent = a.get("consent.analytics") === true;
				// The sanitizer already drops these without consent; checked again here.
				const visitor = consent && UUID.test(s(a, "visitor.id")) ? s(a, "visitor.id") : null;
				const fp = consent && FINGERPRINT.test(s(a, "browser.fingerprint")) ? s(a, "browser.fingerprint") : null;
				const isView = name === SPAN_PAGE_VIEW;
				const isLoad = name === SPAN_PAGE_LOAD;
				views.push({
					database_config_id: ctx.databaseConfigId,
					project_id: ctx.projectId,
					started_at: started,
					page_view_id: pageViewId,
					record: isView ? "view" : "start",
					session_id: session,
					visitor_id: visitor,
					browser_fp: fp,
					edge_fp: null,
					edge_sid: null,
					client_ip: client.ip,
					client_network: client.network,
					country,
					...base,
					path,
					view_kind: isView ? s(a, "browser.page_view.kind") : name === SPAN_PAGE_LOAD ? "page_load" : "route_change",
					referrer_origin: isLoad ? s(a, "browser.referrer.origin") : "",
					utm_source: isLoad ? s(a, "browser.utm.source") : "",
					utm_medium: isLoad ? s(a, "browser.utm.medium") : "",
					utm_campaign: isLoad ? s(a, "browser.utm.campaign") : "",
					utm_term: isLoad ? s(a, "browser.utm.term") : "",
					utm_content: isLoad ? s(a, "browser.utm.content") : "",
					engaged_ms: isView ? n(a, "browser.engagement.time_ms", 86_400_000) : 0,
					scroll_depth: isView ? n(a, "browser.engagement.scroll_depth_pct", 100) : 0,
					sections: isView ? s(a, "browser.sections") : "",
					sections_viewed: isView ? n(a, "browser.sections.viewed", 50) : 0,
					consent: consent ? 1 : 0,
					consent_source: s(a, "consent.source"),
					reported_at: reported,
				});
				const day = new Date(started).toISOString().slice(0, 10);
				const ip = ipIdentifier(client);
				for (const link of linksOf({ session, ...(visitor ? { visitor_id: visitor } : {}), ...(fp ? { browser_fp: fp } : {}), ...(ip ? { ip } : {}) })) {
					const key = `${day}|${link.aKind}|${link.aValue}|${link.bKind}|${link.bValue}`;
					const known = linkKeys.get(key);
					if (known) {
						known.first_seen = Math.min(known.first_seen, reported);
						known.last_seen = Math.max(known.last_seen, reported);
						known.hits += 1;
						continue;
					}
					linkKeys.set(key, {
						database_config_id: ctx.databaseConfigId,
						project_id: ctx.projectId,
						day,
						a_kind: link.aKind,
						a_value: link.aValue,
						b_kind: link.bKind,
						b_value: link.bValue,
						confidence: link.confidence,
						first_seen: reported,
						last_seen: reported,
						hits: 1,
					});
				}
			}
		}
	}
	return { views, links: Array.from(linkKeys.values()) };
}
