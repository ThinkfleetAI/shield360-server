import type { CostRow, SeatRow, SpendWindow } from "@/lib/platform/spend/types";
import { cost, daysIn, seatCostRows } from "@/lib/platform/spend/types";
import {
	AUDIT_RETENTION_DAYS,
	AUDIT_WINDOW_HOURS,
	COPILOT_INTERACTION_RECORD_TYPE,
	COPILOT_SKUS,
	M365_COPILOT_LIST_PRICE,
	M365_COPILOT_PRODUCT,
	USAGE_REPORT_APP_FIELDS,
	appForClass,
	appForHost,
	type M365CopilotApp,
} from "./constants";
import { M365SourceError, graphBetaOf, graphOf, isGuid, m365All, m365Fetch, m365Json, m365Token, manageOf, type M365Credentials, type M365Options } from "./graph";

// SHIELD: Microsoft 365 Copilot — what the connector reads, part by part.
//
//   licences        GET /subscribedSkus, GET /users?$filter=assignedLicenses/any(...)
//                   LicenseAssignment.Read.All, User.Read.All          always
//   usage report    GET /beta/copilot/reports/getMicrosoft365CopilotUsageUserDetail
//                   Reports.Read.All                                    on by default
//   audit records   Office 365 Management Activity API, Audit.General,
//                   CopilotInteraction (record type 261)
//                   ActivityFeed.Read                                   off by default
//   interactions    GET /copilot/users/{id}/interactionHistory/getAllEnterpriseInteractions
//                   AiEnterpriseInteraction.Read.All                    off by default
//
// Nothing here stores anything: it returns rows, keeping only metadata from
// audit records (never file names, site URLs or context ids, which the
// schema flags as personal data), and an interaction's text only when the
// organisation opted in to keeping it.

export type CopilotLicence = { skuId: string; partNumber: string; name: string; purchased: number; assigned: number };

export type LicensedUser = { id: string; upn: string; displayName: string; mail: string; enabled: boolean; guest: boolean; skuId: string };

export type ActivityRow = {
	/** The report's user principal name, or Microsoft's concealed id when the tenant conceals names. */
	upn: string;
	displayName: string;
	app: M365CopilotApp;
	/** YYYY-MM-DD. */
	lastActivity: string;
	reportDate: string;
	concealed: boolean;
};

export type InteractionRow = {
	source: "audit" | "export";
	recordId: string;
	/** The user's principal name, as the record names them. */
	upn: string;
	app: M365CopilotApp;
	host: string;
	createdAt: string;
	threadId: string;
	interactionType: string;
	prompts: number;
	responses: number;
	resources: number;
	sensitivityLabels: string[];
	policyHits: number;
	jailbreak: boolean;
	xpia: boolean;
	webSearch: boolean;
	models: string[];
	/** The prompt or response text: only when the organisation keeps content, else "". Encrypted before it is written. */
	content: string;
};

export type M365Parts = {
	usageReports: boolean;
	auditEvents: boolean;
	interactionHistory: boolean;
	interactionContent: boolean;
};

export type M365Watermarks = { auditUntil?: string; exportUntil?: string };

export type M365Result = {
	licences: CopilotLicence[];
	users: LicensedUser[];
	seats: SeatRow[];
	costs: CostRow[];
	activity: ActivityRow[];
	interactions: InteractionRow[];
	watermarks: M365Watermarks;
	/** Whether `activity` is this run's full report; when not, the activity already stored is kept. */
	activityRead: boolean;
	/** The usage report's names are concealed: activity cannot be tied to people. */
	concealed: boolean;
	/** Short notes for the connector card. */
	notes: string[];
	/** Optional parts that could not be read this run; everything else was. Their watermarks did not move. */
	failures: string[];
};

const MAX_USERS = 100_000;
const MAX_AUDIT_BLOBS = 2_000;
const MAX_INTERACTIONS = 200_000;
/** Interaction history is read per person; at most this many people per sync, the rest on the next. */
export const MAX_EXPORT_USERS = 500;
const MAX_CONTENT = 4_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const text = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const day = (v: unknown) => {
	const s = text(v).trim();
	return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "";
};

// ---------------------------------------------------------------- licences

type Sku = { skuId?: string; skuPartNumber?: string; consumedUnits?: number; prepaidUnits?: { enabled?: number } };
type GraphUser = { id: string; userPrincipalName?: string; displayName?: string; mail?: string; accountEnabled?: boolean; userType?: string };

export function copilotSkus(skus: Sku[]): CopilotLicence[] {
	const out: CopilotLicence[] = [];
	for (const sku of skus) {
		const known = COPILOT_SKUS.find((k) => k.skuId === String(sku.skuId || "").toLowerCase() || k.partNumber.toLowerCase() === String(sku.skuPartNumber || "").toLowerCase());
		if (!known || !sku.skuId) continue;
		out.push({
			skuId: sku.skuId.toLowerCase(),
			partNumber: sku.skuPartNumber || known.partNumber,
			name: known.name,
			purchased: Number(sku.prepaidUnits?.enabled) || 0,
			assigned: Number(sku.consumedUnits) || 0,
		});
	}
	return out;
}

export async function readLicences(bearer: string, o: M365Options): Promise<{ licences: CopilotLicence[]; users: LicensedUser[] }> {
	const graph = graphOf(o);
	const { data } = await m365Json<{ value?: Sku[] }>(
		`${graph}/subscribedSkus?$select=skuId,skuPartNumber,consumedUnits,prepaidUnits`,
		{ headers: { Authorization: `Bearer ${bearer}` } },
		o,
		"Reading licenses (needs LicenseAssignment.Read.All)"
	);
	const licences = copilotSkus(data?.value || []);
	const users: LicensedUser[] = [];
	const seen = new Set<string>();
	for (const licence of licences) {
		if (!isGuid(licence.skuId)) continue;
		const filter = encodeURIComponent(`assignedLicenses/any(x:x/skuId eq ${licence.skuId})`);
		const rows = await m365All<GraphUser>(
			`${graph}/users?$filter=${filter}&$select=id,userPrincipalName,displayName,mail,accountEnabled,userType&$top=999`,
			bearer,
			o,
			"Reading Copilot license holders (needs User.Read.All)",
			MAX_USERS
		);
		for (const u of rows) {
			if (!u.id || seen.has(u.id)) continue;
			seen.add(u.id);
			const upn = text(u.userPrincipalName).toLowerCase();
			users.push({
				id: u.id,
				upn,
				displayName: text(u.displayName),
				mail: text(u.mail).toLowerCase(),
				enabled: u.accountEnabled !== false,
				guest: u.userType === "Guest" || upn.includes("#ext#"),
				skuId: licence.skuId,
			});
		}
	}
	return { licences, users };
}

// ---------------------------------------------------------------- usage report

const CONCEALED = /^[0-9a-f]{32}$/i;
const normaliseKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A CSV report body as rows of normalised header → value. Quoted fields with commas and doubled quotes are handled. */
export function parseCsv(body: string): Record<string, string>[] {
	const records: string[][] = [];
	let field = "";
	let row: string[] = [];
	let quoted = false;
	const input = body.replace(/^﻿/, "");
	for (let i = 0; i < input.length; i++) {
		const c = input[i];
		if (quoted) {
			if (c === '"' && input[i + 1] === '"') {
				field += '"';
				i++;
			} else if (c === '"') quoted = false;
			else field += c;
		} else if (c === '"') quoted = true;
		else if (c === ",") {
			row.push(field);
			field = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && input[i + 1] === "\n") i++;
			row.push(field);
			field = "";
			if (row.some((v) => v !== "")) records.push(row);
			row = [];
		} else field += c;
	}
	row.push(field);
	if (row.some((v) => v !== "")) records.push(row);
	const [head, ...rest] = records;
	if (!head) return [];
	const keys = head.map(normaliseKey);
	return rest.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
}

/** One report row (JSON or CSV, either naming) as activity rows, one per app used. */
export function activityFromReport(row: Record<string, unknown>): { upn: string; displayName: string; lastActivity: string; reportDate: string; rows: ActivityRow[] } {
	const n: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(row)) n[normaliseKey(k)] = v;
	const upn = text(n.userprincipalname).trim().toLowerCase();
	const displayName = text(n.displayname).trim();
	const reportDate = day(n.reportrefreshdate);
	const concealed = CONCEALED.test(upn);
	const rows: ActivityRow[] = [];
	for (const [field, app] of Object.entries(USAGE_REPORT_APP_FIELDS)) {
		const last = day(n[field]);
		if (last) rows.push({ upn, displayName: concealed ? "" : displayName, app, lastActivity: last, reportDate, concealed });
	}
	return { upn, displayName, lastActivity: day(n.lastactivitydate), reportDate, rows };
}

export async function readUsageReport(bearer: string, o: M365Options): Promise<Record<string, unknown>[]> {
	// The /copilot path is current; the beta endpoint answers JSON. D90 is a
	// period both report versions accept; the per-app dates are absolute.
	let next: string | undefined = `${graphBetaOf(o)}/copilot/reports/getMicrosoft365CopilotUsageUserDetail(period='D90')`;
	const out: Record<string, unknown>[] = [];
	for (let page = 0; next && page < 1000; page++) {
		const res = await m365Fetch(next, { headers: { Authorization: `Bearer ${bearer}`, Accept: "application/json" } }, o);
		const body = res.body.toString("utf8");
		if (res.status < 200 || res.status >= 300) {
			throw new M365SourceError(`Reading the Copilot usage report failed (needs Reports.Read.All; HTTP ${res.status}): ${body.slice(0, 200)}`, res.status);
		}
		let parsed: { value?: Record<string, unknown>[]; "@odata.nextLink"?: string } | null = null;
		try {
			parsed = JSON.parse(body);
		} catch {
			// The v1.0 report answers CSV; read it as such.
			out.push(...parseCsv(body));
			break;
		}
		out.push(...(parsed?.value || []));
		next = parsed?.["@odata.nextLink"];
	}
	return out;
}

// ---------------------------------------------------------------- audit records

type AuditRecord = {
	Id?: string;
	RecordType?: number;
	Operation?: string;
	CreationTime?: string;
	UserId?: string;
	CopilotEventData?: {
		AppHost?: string;
		ThreadId?: string;
		Messages?: { isPrompt?: boolean; IsPrompt?: boolean; JailbreakDetected?: boolean }[];
		AccessedResources?: { SensitivityLabelId?: string; PolicyDetails?: unknown; XPIADetected?: boolean; Status?: string }[];
		AISystemPlugin?: { Id?: string }[];
		ModelTransparencyDetails?: { ModelProviderName?: string; ModelName?: string }[];
	};
};

const auditTime = (d: Date) => d.toISOString().slice(0, 19);
const isoOf = (raw: string) => {
	if (!raw) return "";
	const withZone = /[zZ]|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw}Z`;
	const t = Date.parse(withZone);
	return Number.isFinite(t) ? new Date(t).toISOString() : "";
};

/** A CopilotInteraction audit record's metadata. Null for any other record. */
export function interactionFromAudit(record: AuditRecord): InteractionRow | null {
	if (record.RecordType !== COPILOT_INTERACTION_RECORD_TYPE && record.Operation !== "CopilotInteraction") return null;
	const e = record.CopilotEventData || {};
	const createdAt = isoOf(text(record.CreationTime));
	if (!record.Id || !createdAt) return null;
	const messages = e.Messages || [];
	const resources = e.AccessedResources || [];
	const models = (e.ModelTransparencyDetails || [])
		.map((m) => [text(m.ModelProviderName), text(m.ModelName)].filter(Boolean).join("/"))
		.filter(Boolean);
	return {
		source: "audit",
		recordId: text(record.Id),
		upn: text(record.UserId).toLowerCase(),
		app: appForHost(text(e.AppHost)),
		host: text(e.AppHost).slice(0, 64),
		createdAt,
		threadId: text(e.ThreadId).slice(0, 200),
		interactionType: "",
		prompts: messages.filter((m) => m.isPrompt === true || m.IsPrompt === true).length,
		responses: messages.filter((m) => m.isPrompt === false || m.IsPrompt === false).length,
		resources: resources.length,
		sensitivityLabels: Array.from(new Set(resources.map((r) => text(r.SensitivityLabelId)).filter((id) => isGuid(id)))).sort(),
		policyHits: resources.filter((r) => r.PolicyDetails !== undefined && r.PolicyDetails !== null && r.PolicyDetails !== "").length,
		jailbreak: messages.some((m) => m.JailbreakDetected === true),
		xpia: resources.some((r) => r.XPIADetected === true),
		// Plugin names are personal data in the schema; only whether the web was searched is kept.
		webSearch: (e.AISystemPlugin || []).some((p) => text(p.Id) === "BingWebSearch"),
		models: Array.from(new Set(models)).slice(0, 10),
		content: "",
	};
}

/** The 24-hour windows the Management Activity API may be asked for, from `from` to `to`. */
export function auditWindows(from: Date, to: Date): { start: Date; end: Date }[] {
	const windows: { start: Date; end: Date }[] = [];
	for (let start = from; start < to; ) {
		const end = new Date(Math.min(start.getTime() + AUDIT_WINDOW_HOURS * HOUR_MS, to.getTime()));
		windows.push({ start, end });
		start = end;
	}
	return windows;
}

export async function readAuditInteractions(
	c: M365Credentials,
	o: M365Options,
	since: string | undefined,
	now: Date
): Promise<{ interactions: InteractionRow[]; until: string; notes: string[] }> {
	const bearer = await m365Token(c, "manage", o);
	const base = `${manageOf(o)}/api/v1.0/${encodeURIComponent(c.tenantId)}/activity/feed`;
	const auth = { Authorization: `Bearer ${bearer}` };
	const notes: string[] = [];
	const what = "Reading the audit log (needs ActivityFeed.Read on Office 365 Management APIs, and auditing on)";
	const { data: subs } = await m365Json<{ contentType?: string; status?: string }[]>(`${base}/subscriptions/list`, { headers: auth }, o, what);
	const enabled = (Array.isArray(subs) ? subs : []).some((s) => s.contentType === "Audit.General" && String(s.status).toLowerCase() === "enabled");
	if (!enabled) {
		await m365Json(`${base}/subscriptions/start?contentType=Audit.General`, { method: "POST", headers: auth }, o, what);
		notes.push("audit subscription started; the first records can take up to 12 hours");
	}
	// Content is kept for seven days; never ask for older, and start a little inside the limit.
	const oldest = new Date(now.getTime() - AUDIT_RETENTION_DAYS * DAY_MS + HOUR_MS);
	const parsed = since ? new Date(since) : null;
	const from = parsed && Number.isFinite(parsed.getTime()) && parsed > oldest ? parsed : oldest;
	if (parsed && parsed < oldest) notes.push("audit records older than seven days were no longer available");
	const interactions: InteractionRow[] = [];
	const seenRecords = new Set<string>();
	let blobs = 0;
	let until = from;
	for (const window of auditWindows(from, now)) {
		let next: string | null = `${base}/subscriptions/content?contentType=Audit.General&startTime=${auditTime(window.start)}&endTime=${auditTime(window.end)}`;
		const uris: string[] = [];
		while (next) {
			const listing: { data: { contentUri?: string }[]; headers: Headers } = await m365Json<{ contentUri?: string }[]>(next, { headers: auth }, o, what);
			for (const item of Array.isArray(listing.data) ? listing.data : []) if (item.contentUri) uris.push(item.contentUri);
			next = listing.headers.get("NextPageUri");
		}
		if (blobs + uris.length > MAX_AUDIT_BLOBS) {
			notes.push("more audit content than one sync reads; the rest follows on the next sync");
			break;
		}
		for (const uri of uris) {
			const { data: records } = await m365Json<AuditRecord[]>(uri, { headers: auth }, o, what);
			blobs += 1;
			for (const record of Array.isArray(records) ? records : []) {
				const row = interactionFromAudit(record);
				// A record can be listed in more than one blob; keep it once.
				if (row && !seenRecords.has(row.recordId)) {
					seenRecords.add(row.recordId);
					interactions.push(row);
				}
			}
		}
		until = window.end;
		if (interactions.length >= MAX_INTERACTIONS) break;
	}
	return { interactions, until: until.toISOString(), notes };
}

// ---------------------------------------------------------------- interaction history

type AiInteraction = {
	id?: string;
	sessionId?: string;
	appClass?: string;
	interactionType?: string;
	createdDateTime?: string;
	body?: { contentType?: string; content?: string };
};

const stripHtml = (value: string) => value.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

export function interactionFromExport(item: AiInteraction, upn: string, keepContent: boolean): InteractionRow | null {
	const createdAt = isoOf(text(item.createdDateTime));
	if (!item.id || !createdAt) return null;
	const type = text(item.interactionType);
	const body = text(item.body?.content);
	return {
		source: "export",
		recordId: text(item.id).slice(0, 200),
		upn,
		app: appForClass(text(item.appClass)),
		host: text(item.appClass).split(".").pop()?.slice(0, 64) || "",
		createdAt,
		threadId: text(item.sessionId).slice(0, 200),
		interactionType: type === "userPrompt" || type === "aiResponse" ? type : "",
		prompts: type === "userPrompt" ? 1 : 0,
		responses: type === "aiResponse" ? 1 : 0,
		resources: 0,
		sensitivityLabels: [],
		policyHits: 0,
		jailbreak: false,
		xpia: false,
		webSearch: false,
		models: [],
		content: keepContent && body ? (item.body?.contentType === "html" ? stripHtml(body) : body).slice(0, MAX_CONTENT) : "",
	};
}

export async function readInteractionHistory(
	bearer: string,
	o: M365Options,
	users: LicensedUser[],
	since: string | undefined,
	now: Date,
	keepContent: boolean
): Promise<{ interactions: InteractionRow[]; until: string; notes: string[] }> {
	const parsed = since ? new Date(since) : null;
	const from = parsed && Number.isFinite(parsed.getTime()) ? parsed : new Date(now.getTime() - AUDIT_RETENTION_DAYS * DAY_MS);
	const notes: string[] = [];
	const people = users.filter((u) => u.enabled && isGuid(u.id));
	if (people.length > MAX_EXPORT_USERS) notes.push(`interaction history read for the first ${MAX_EXPORT_USERS} licensed people`);
	const filter = encodeURIComponent(`createdDateTime gt ${from.toISOString()} and createdDateTime lt ${now.toISOString()}`);
	const interactions: InteractionRow[] = [];
	for (const user of people.slice(0, MAX_EXPORT_USERS)) {
		const items = await m365All<AiInteraction>(
			`${graphOf(o)}/copilot/users/${user.id}/interactionHistory/getAllEnterpriseInteractions?$top=100&$filter=${filter}`,
			bearer,
			o,
			"Reading Copilot interaction history (needs AiEnterpriseInteraction.Read.All)",
			MAX_INTERACTIONS
		);
		for (const item of items) {
			const row = interactionFromExport(item, user.upn, keepContent);
			if (row) interactions.push(row);
		}
		if (interactions.length >= MAX_INTERACTIONS) break;
	}
	return { interactions, until: now.toISOString(), notes };
}

// ---------------------------------------------------------------- seats and costs

const daysInMonth = (d: string) => {
	const [y, m] = d.split("-").map(Number);
	return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** Licences bought but given to nobody, as daily cost rows at the seat price. */
export function unassignedCostRows(licences: CopilotLicence[], price: number, window: SpendWindow): CostRow[] {
	const unassigned = licences.reduce((sum, l) => sum + Math.max(0, l.purchased - l.assigned), 0);
	if (!unassigned || !price) return [];
	return daysIn(window).map((d) =>
		cost({ day: d, product: M365_COPILOT_PRODUCT, item: "unassigned licences", amount: (unassigned * price) / daysInMonth(d), quantity: unassigned, unit: "licences" })
	);
}

/** The seats: one per licensed person, last active as the usage report says. */
export function seatsOf(users: LicensedUser[], licences: CopilotLicence[], lastActive: Map<string, string>, price: number): SeatRow[] {
	return users.map((u) => {
		const licence = licences.find((l) => l.skuId === u.skuId);
		const last = lastActive.get(u.upn) || "";
		return {
			product: M365_COPILOT_PRODUCT,
			user: u.upn || u.mail,
			displayName: u.displayName || u.upn,
			plan: licence?.partNumber || "",
			monthlyCost: price,
			currency: "USD",
			assignedAt: null,
			lastActiveAt: last ? `${last}T00:00:00.000Z` : null,
		};
	});
}

// ---------------------------------------------------------------- the sync

export async function fetchM365Copilot(
	c: M365Credentials,
	parts: M365Parts,
	window: SpendWindow,
	o: M365Options & { seatPrice?: number; watermarks?: M365Watermarks; now?: Date }
): Promise<M365Result> {
	const now = o.now ?? new Date();
	const price = o.seatPrice ?? M365_COPILOT_LIST_PRICE;
	const bearer = await m365Token(c, "graph", o);
	const { licences, users } = await readLicences(bearer, o);
	const notes: string[] = [];
	if (!licences.length) notes.push("no Microsoft 365 Copilot licenses in this tenant");

	// The licences above are the connector's floor: without them it fails.
	// Each optional part below fails on its own, named on the connector card,
	// and leaves its watermark where it was so the next sync reads it again.
	const failures: string[] = [];
	const part = async (name: string, read: () => Promise<void>) => {
		try {
			await read();
		} catch (error) {
			failures.push(`${name}: ${(error as Error).message.slice(0, 300)}`);
		}
	};

	let activity: ActivityRow[] = [];
	let concealed = false;
	const lastActive = new Map<string, string>();
	if (parts.usageReports) {
		await part("usage report", async () => {
			for (const raw of await readUsageReport(bearer, o)) {
				const parsed = activityFromReport(raw);
				if (CONCEALED.test(parsed.upn)) concealed = true;
				if (parsed.lastActivity) lastActive.set(parsed.upn, parsed.lastActivity);
				activity.push(...parsed.rows);
			}
		});
		if (concealed) notes.push("the usage report conceals names, so activity cannot be tied to people (Microsoft 365 admin center → Settings → Org settings → Reports)");
	}

	const watermarks: M365Watermarks = { ...(o.watermarks || {}) };
	const interactions: InteractionRow[] = [];
	if (parts.auditEvents) {
		await part("audit records", async () => {
			const audit = await readAuditInteractions(c, o, watermarks.auditUntil, now);
			interactions.push(...audit.interactions);
			watermarks.auditUntil = audit.until;
			notes.push(...audit.notes);
		});
	}
	if (parts.interactionHistory) {
		await part("interaction history", async () => {
			const exported = await readInteractionHistory(bearer, o, users, watermarks.exportUntil, now, parts.interactionContent);
			interactions.push(...exported.interactions);
			watermarks.exportUntil = exported.until;
			notes.push(...exported.notes);
		});
	}
	// Without the usage report, a seat's last use is its newest interaction.
	const activityRead = parts.usageReports && !failures.some((f) => f.startsWith("usage report"));
	if (!activityRead) {
		for (const i of interactions) {
			const d = i.createdAt.slice(0, 10);
			if (d > (lastActive.get(i.upn) || "")) lastActive.set(i.upn, d);
		}
		activity = [];
	}

	const seats = seatsOf(users, licences, lastActive, price);
	return {
		licences,
		users,
		seats,
		costs: [...seatCostRows(seats, window), ...unassignedCostRows(licences, price, window)],
		activity,
		interactions,
		watermarks,
		activityRead,
		concealed,
		notes,
		failures,
	};
}
