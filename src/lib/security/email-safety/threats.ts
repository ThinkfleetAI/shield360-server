import prisma from "@/lib/prisma";
import { buildIndex, lookupAny } from "@/lib/security/threat-intel/match";
import { loadIndicators } from "@/lib/security/threat-intel/store";
import { decryptValue } from "@/utils/crypto";
import {
	EMAIL_VERDICTS,
	SEVERITY_RANK,
	THREAT_SOURCES,
	THREAT_STATUSES,
	type EmailCampaign,
	type EmailThreatView,
	type EmailVerdict,
	type StoredIndicators,
	type StoredReason,
	type ThreatSource,
	type ThreatStatus,
} from "./types";

// SHIELD: email safety screen (Security → Detect → Email safety) — the kept
// emails of the caller's current environment, from the campaigns down to one
// email's raw record: its verdict, every reason, the link analysis (each host
// with what threat intel knows and how many other kept emails carried it),
// the case it opened, and the stored record itself. Reads are bounded
// (MAX_ROWS in the window). People are pseudonyms (the first characters of
// a keyed hash); the subject and sender exist only when the organization
// opted in, encrypted, and are shown only to a viewer allowed to see
// addresses who asks for them (the route audits it).

export const EMAIL_THREATS_DAYS = [1, 7, 30, 90] as const;
export const MAX_ROWS = 1_000;
export const LIST_ROWS = 200;
const PSEUDONYM = 6;

export type ThreatFilter = {
	days: number;
	verdict?: EmailVerdict;
	status?: ThreatStatus;
	source?: ThreatSource;
	campaign?: string;
	sender?: string;
	recipient?: string;
	host?: string;
};

const KEY = /^[a-f0-9]{6,32}$/;
const HOST = /^[a-z0-9.-]{1,253}$/;

/** Reads the filter from a query string; anything malformed is a field name (the route answers 400). */
export function parseThreatFilter(params: URLSearchParams): { ok: true; filter: ThreatFilter } | { ok: false; field: string } {
	const days = Number(params.get("days") ?? 7);
	if (!(EMAIL_THREATS_DAYS as readonly number[]).includes(days)) return { ok: false, field: "days" };
	const filter: ThreatFilter = { days };
	const verdict = params.get("verdict");
	if (verdict) {
		if (!(EMAIL_VERDICTS as readonly string[]).includes(verdict)) return { ok: false, field: "verdict" };
		filter.verdict = verdict as EmailVerdict;
	}
	const status = params.get("status");
	if (status) {
		if (!(THREAT_STATUSES as readonly string[]).includes(status)) return { ok: false, field: "status" };
		filter.status = status as ThreatStatus;
	}
	const source = params.get("source");
	if (source) {
		if (!(THREAT_SOURCES as readonly string[]).includes(source)) return { ok: false, field: "source" };
		filter.source = source as ThreatSource;
	}
	for (const k of ["campaign", "sender", "recipient"] as const) {
		const v = params.get(k);
		if (!v) continue;
		if (!KEY.test(v)) return { ok: false, field: k };
		filter[k] = v;
	}
	const host = params.get("host")?.toLowerCase();
	if (host) {
		if (!HOST.test(host)) return { ok: false, field: "host" };
		filter.host = host;
	}
	return { ok: true, filter };
}

const pseudo = (hash: string | null | undefined) => (hash ? hash.slice(0, PSEUDONYM) : null);

const asReasons = (v: unknown): StoredReason[] => (Array.isArray(v) ? (v as StoredReason[]).filter((r) => r && typeof r.text === "string").slice(0, 30) : []);
const asIndicators = (v: unknown): StoredIndicators => {
	const o = (v && typeof v === "object" ? v : {}) as Partial<StoredIndicators>;
	const list = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string").slice(0, 20) : []);
	return { hosts: list(o.hosts), hashes: list(o.hashes), lookalikeOf: list(o.lookalikeOf), ...(typeof o.senderDomain === "string" ? { senderDomain: o.senderDomain.slice(0, 253) } : {}) };
};

type Row = {
	id: string;
	source: string;
	verdict: string;
	score: number;
	headline: string;
	reasons: unknown;
	indicators: unknown;
	tactic: string | null;
	aiConfidence: number | null;
	status: string;
	campaignKey: string | null;
	senderHash: string | null;
	recipientHash: string | null;
	caseId: string | null;
	connectorAction?: string | null;
	createdAt: Date;
};

export type ThreatRowView = EmailThreatView & { sender: string | null; campaign: string | null; /** SHIELD: email connectors — tagged | quarantined | released. */ connectorAction: string | null };

function view(r: Row): ThreatRowView {
	return {
		id: r.id,
		source: r.source as ThreatSource,
		verdict: r.verdict as EmailVerdict,
		score: r.score,
		headline: r.headline,
		reasons: asReasons(r.reasons),
		indicators: asIndicators(r.indicators),
		tactic: r.tactic,
		aiConfidence: r.aiConfidence,
		status: r.status as ThreatStatus,
		campaignKey: r.campaignKey,
		campaign: pseudo(r.campaignKey),
		recipient: pseudo(r.recipientHash),
		sender: pseudo(r.senderHash),
		caseId: r.caseId,
		connectorAction: r.connectorAction ?? null,
		createdAt: r.createdAt.toISOString(),
	};
}

const SELECT = {
	id: true,
	source: true,
	verdict: true,
	score: true,
	headline: true,
	reasons: true,
	indicators: true,
	tactic: true,
	aiConfidence: true,
	status: true,
	campaignKey: true,
	senderHash: true,
	recipientHash: true,
	caseId: true,
	connectorAction: true,
	createdAt: true,
} as const;

const VERDICT_RANK: Record<string, number> = { safe: 0, suspicious: 1, likely_social_engineering: 2 };

/** Whether one row passes the filter (pseudonyms match by prefix). Pure. */
export function matches(r: ThreatRowView & { campaignKey: string | null }, f: ThreatFilter): boolean {
	if (f.verdict && r.verdict !== f.verdict) return false;
	if (f.status && r.status !== f.status) return false;
	if (f.source && r.source !== f.source) return false;
	if (f.campaign && !(r.campaignKey ?? "").startsWith(f.campaign)) return false;
	if (f.sender && !(r.sender ?? "").startsWith(f.sender.slice(0, PSEUDONYM))) return false;
	if (f.recipient && !(r.recipient ?? "").startsWith(f.recipient.slice(0, PSEUDONYM))) return false;
	if (f.host && !r.indicators.hosts.includes(f.host)) return false;
	return true;
}

/** Campaigns from the rows: the same campaign key, its worst verdict, people and hosts. Pure. */
export function campaignsOf(rows: ThreatRowView[]): EmailCampaign[] {
	const by = new Map<string, { rows: ThreatRowView[] }>();
	for (const r of rows) {
		if (!r.campaignKey) continue;
		const c = by.get(r.campaignKey) ?? { rows: [] };
		c.rows.push(r);
		by.set(r.campaignKey, c);
	}
	return Array.from(by.entries())
		.map(([key, { rows: rs }]) => {
			const worst = rs.reduce((w, r) => (VERDICT_RANK[r.verdict] > VERDICT_RANK[w] ? r.verdict : w), "safe" as EmailVerdict);
			const hosts = Array.from(new Set(rs.flatMap((r) => r.indicators.hosts))).slice(0, 5);
			const tactic = rs.find((r) => r.tactic && r.tactic !== "none")?.tactic ?? null;
			const times = rs.map((r) => r.createdAt).sort();
			return {
				key: key.slice(0, 12),
				label: hosts[0] ?? key.slice(0, PSEUDONYM),
				verdict: worst,
				emails: rs.length,
				recipients: new Set(rs.map((r) => r.recipient).filter(Boolean)).size,
				firstAt: times[0],
				lastAt: times[times.length - 1],
				hosts,
				tactic,
			};
		})
		.sort((a, b) => b.emails - a.emails || VERDICT_RANK[b.verdict] - VERDICT_RANK[a.verdict])
		.slice(0, 50);
}

export type EmailThreatList = {
	summary: { total: number; reported: number; detected: number; likely: number; quarantined: number; campaigns: number; withCase: number; days: number; /** SHIELD: email connectors. */ connector: number };
	campaigns: EmailCampaign[];
	threats: ThreatRowView[];
	/** How many rows passed the filter (the list shows at most LIST_ROWS). */
	matched: number;
	/** True when the window held more than MAX_ROWS kept emails and only the newest were read. */
	partial: boolean;
	filter: ThreatFilter;
};

export async function listEmailThreats(databaseConfigId: string, filter: ThreatFilter, now = new Date()): Promise<EmailThreatList> {
	const since = new Date(now.getTime() - filter.days * 86_400_000);
	const rows = (await prisma.emailThreat.findMany({ where: { databaseConfigId, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: MAX_ROWS + 1, select: SELECT })) as Row[];
	const partial = rows.length > MAX_ROWS;
	const all = rows.slice(0, MAX_ROWS).map(view);
	const filtered = all.filter((r) => matches(r, filter));
	const campaigns = campaignsOf(filtered);
	return {
		summary: {
			total: filtered.length,
			reported: filtered.filter((r) => r.source === "addin_report").length,
			detected: filtered.filter((r) => r.source !== "addin_report").length,
			likely: filtered.filter((r) => r.verdict === "likely_social_engineering").length,
			quarantined: filtered.filter((r) => r.status === "quarantined").length,
			campaigns: campaigns.length,
			withCase: filtered.filter((r) => r.caseId).length,
			days: filter.days,
			connector: filtered.filter((r) => r.source === "connector").length,
		},
		campaigns,
		threats: filtered.slice(0, LIST_ROWS).map((r) => ({ ...r, campaignKey: r.campaignKey ? r.campaignKey.slice(0, 12) : null })),
		matched: filtered.length,
		partial,
		filter,
	};
}

export type HostAnalysis = {
	host: string;
	/** What the environment's threat intel says about it, or null when nothing. */
	reputation: { source: string; confidence: number } | null;
	/** Whether a lookalike check named it as imitating a domain. */
	lookalikeOf: string | null;
	/** Other kept emails in the last 30 days that carried this host. */
	otherEmails: number;
	/** The link findings that name this host. */
	findings: StoredReason[];
};

export type EmailThreatDetail = {
	threat: ThreatRowView;
	/** Why, in one sentence per reason, worst first. */
	reasons: StoredReason[];
	links: HostAnalysis[];
	hashes: { sha256: string; reputation: { source: string; confidence: number } | null }[];
	campaign: { emails: number; recipients: number; firstAt: string | null; lastAt: string | null } | null;
	/** The case it opened or joined, when it has one: id and status only (the case keeps its text). */
	case: { id: string; status: string; severity: string } | null;
	/** "kept" when the organization opted in to keeping the subject and sender (encrypted). */
	details: { state: "not_kept" } | { state: "hidden" } | { state: "shown"; subject: string; sender: string } | { state: "unreadable" };
	/** SHIELD: email connectors — the masked body, kept only when the organization opted in (encrypted); shown like the details. */
	body: { state: "not_kept" } | { state: "hidden" } | { state: "shown"; text: string } | { state: "unreadable" };
	/** SHIELD: email connectors — the connector that found it and what it did, when one did. */
	connector: { provider: string | null; action: string | null; present: boolean } | null;
	/** The stored record, as kept (pseudonyms in place of keyed hashes). */
	raw: Record<string, unknown>;
	statusChangedBy: string | null;
	updatedAt: string;
};

export async function emailThreatDetail(databaseConfigId: string, id: string, opts: { reveal: boolean }, now = new Date()): Promise<EmailThreatDetail | null> {
	const row = await prisma.emailThreat.findFirst({
		where: { id, databaseConfigId },
		select: { ...SELECT, senderDomainHash: true, messageKey: true, reporterUserId: true, sealedDetails: true, statusByUserId: true, updatedAt: true, connectorId: true, providerMessageId: true, sealedBody: true },
	});
	if (!row) return null;
	const threat = view(row as Row);
	const reasons = [...threat.reasons].sort((a, b) => (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0));
	const since = new Date(now.getTime() - 30 * 86_400_000);

	const index = await loadIndicators(databaseConfigId)
		.then(buildIndex)
		.catch(() => null);
	const rep = (value: string) => {
		if (!index) return null;
		const best = lookupAny(index, value).sort((a, b) => b.confidence - a.confidence)[0];
		return best ? { source: best.source, confidence: best.confidence } : null;
	};
	const linkFindings = reasons.filter((r) => typeof r.code === "string" && r.code.startsWith("link_"));
	const links: HostAnalysis[] = await Promise.all(
		threat.indicators.hosts.slice(0, 10).map(async (host) => {
			const otherEmails = await prisma.emailThreat
				.count({ where: { databaseConfigId, id: { not: id }, createdAt: { gte: since }, indicators: { path: ["hosts"], array_contains: [host] } } })
				.catch(() => 0);
			const lookalikeOf = threat.indicators.lookalikeOf.find((d) => linkFindings.some((f) => f.text.includes(host) && f.text.includes(d))) ?? null;
			return { host, reputation: rep(host), lookalikeOf, otherEmails, findings: linkFindings.filter((f) => f.text.includes(host)) };
		})
	);
	const hashes = threat.indicators.hashes.slice(0, 10).map((sha256) => ({ sha256, reputation: rep(sha256) }));

	let campaign: EmailThreatDetail["campaign"] = null;
	if (row.campaignKey) {
		const siblings = await prisma.emailThreat.findMany({ where: { databaseConfigId, campaignKey: row.campaignKey, createdAt: { gte: since } }, select: { recipientHash: true, createdAt: true }, orderBy: { createdAt: "asc" }, take: MAX_ROWS });
		campaign = {
			emails: siblings.length,
			recipients: new Set(siblings.map((s) => s.recipientHash).filter(Boolean)).size,
			firstAt: siblings[0]?.createdAt.toISOString() ?? null,
			lastAt: siblings[siblings.length - 1]?.createdAt.toISOString() ?? null,
		};
	}

	let kase: EmailThreatDetail["case"] = null;
	if (row.caseId) {
		const c = await prisma.securityCase.findFirst({ where: { id: row.caseId, databaseConfigId }, select: { id: true, status: true, severity: true } }).catch(() => null);
		kase = c ? { id: c.id, status: String(c.status), severity: String(c.severity) } : null;
	}

	let details: EmailThreatDetail["details"] = { state: "not_kept" };
	if (row.sealedDetails) {
		if (!opts.reveal) details = { state: "hidden" };
		else {
			try {
				const parsed = JSON.parse(decryptValue(row.sealedDetails)) as { subject?: unknown; sender?: unknown };
				details = { state: "shown", subject: String(parsed.subject ?? "").slice(0, 500), sender: String(parsed.sender ?? "").slice(0, 320) };
			} catch {
				details = { state: "unreadable" };
			}
		}
	}

	let body: EmailThreatDetail["body"] = { state: "not_kept" };
	if (row.sealedBody) {
		if (!opts.reveal) body = { state: "hidden" };
		else {
			try {
				body = { state: "shown", text: decryptValue(row.sealedBody).slice(0, 20_000) };
			} catch {
				body = { state: "unreadable" };
			}
		}
	}
	let connector: EmailThreatDetail["connector"] = null;
	if (row.connectorId) {
		const c = await prisma.emailConnector.findUnique({ where: { id: row.connectorId }, select: { provider: true } }).catch(() => null);
		connector = { provider: c?.provider ?? null, action: row.connectorAction ?? null, present: !!c };
	}

	const raw: Record<string, unknown> = {
		id: row.id,
		source: row.source,
		verdict: row.verdict,
		score: row.score,
		status: row.status,
		headline: row.headline,
		tactic: row.tactic,
		aiConfidence: row.aiConfidence,
		reasons: threat.reasons,
		indicators: threat.indicators,
		sender: pseudo(row.senderHash),
		senderDomain: pseudo(row.senderDomainHash),
		recipient: pseudo(row.recipientHash),
		message: pseudo(row.messageKey),
		campaign: pseudo(row.campaignKey),
		reportedByPerson: !!row.reporterUserId,
		caseId: row.caseId,
		subjectAndSenderKept: !!row.sealedDetails,
		connector: connector?.provider ?? null,
		connectorAction: row.connectorAction ?? null,
		providerMessage: row.providerMessageId ? `${row.providerMessageId.slice(0, 8)}…` : null,
		maskedBodyKept: !!row.sealedBody,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};

	return { threat, reasons, links, hashes, campaign, case: kase, details, body, connector, raw, statusChangedBy: row.statusByUserId ? "person" : null, updatedAt: row.updatedAt.toISOString() };
}
