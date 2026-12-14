import { createHmac } from "crypto";
import prisma from "@/lib/prisma";
import { buildIndex, lookupAny, type IndicatorIndex } from "@/lib/security/threat-intel/match";
import { loadIndicators } from "@/lib/security/threat-intel/store";
import { encryptValue } from "@/utils/crypto";
import { keySecret, mailboxKey } from "./mailbox-key";
import { analyzeEmail, checkLink, type AnalyzeContext, type AnalyzeDeps, type ReputationHit } from "./analyze";
import { runEmailAssist } from "./assist";
import { FREEMAIL_DOMAINS, registrableDomain } from "./domains";
import { domainAge, expandLink } from "./lookups";
import {
	EMAIL_SAFETY_LIMITS as L,
	SEVERITY_RANK,
	type EmailAnalysis,
	type EmailInput,
	type EmailSafetySettingsView,
	type LinkCheck,
	type StoredIndicators,
	type StoredReason,
	type ThreatSource,
} from "./types";

// SHIELD: email safety — the server side of an email check: the
// organization's settings and domains, the environment's threat intel as a
// reputation source, the senders seen, and what is kept.
//
// What is kept: an email judged suspicious or worse, or reported, becomes an
// EmailThreat with the verdict, reasons (sentences built from hosts, brands
// and numbers), indicators (hosts and hashes), and keyed hashes of the
// sender, the sender's domain, the recipient and the message id (the
// recipient's is organization-scoped, mailbox-key.ts, so a mailbox counts once
// per organization however many environments see it). Never the
// body. The subject and sender are kept only when the organization opted in
// (storeDetails), and then only encrypted. A safe email leaves no record
// beyond the sender's keyed hash in EmailSenderSeen.

export type Scope = { organisationId: string; databaseConfigId: string; userId: string };

export const DEFAULT_SETTINGS: EmailSafetySettingsView = {
	aiAssist: true,
	linkExpansion: false,
	domainAgeLookups: true,
	storeDetails: false,
	protectedDomains: [],
	approvedOauthAppIds: [],
	quarantineAllowed: false,
	storeBodies: false,
	blockedSenderDomains: [],
};


/** A keyed hash, per environment: stable for grouping, meaningless outside it. */
export function keyedHash(databaseConfigId: string, kind: string, value: string): string {
	return createHmac("sha256", keySecret()).update(`${databaseConfigId}\u0001${kind}\u0001${value.trim().toLowerCase()}`).digest("hex").slice(0, 32);
}

export async function organisationOf(databaseConfigId: string): Promise<string | null> {
	const row = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	return row?.project?.organisationId ?? null;
}

export async function getSettings(organisationId: string): Promise<EmailSafetySettingsView> {
	const row = await prisma.emailSafetySettings.findUnique({ where: { organisationId } });
	if (!row) return { ...DEFAULT_SETTINGS };
	return {
		aiAssist: row.aiAssist,
		linkExpansion: row.linkExpansion,
		domainAgeLookups: row.domainAgeLookups,
		storeDetails: row.storeDetails,
		protectedDomains: row.protectedDomains,
		approvedOauthAppIds: row.approvedOauthAppIds,
		quarantineAllowed: row.quarantineAllowed ?? false,
		storeBodies: row.storeBodies ?? false,
		blockedSenderDomains: row.blockedSenderDomains ?? [],
	};
}

/** SHIELD: email safety — saves the organization's settings (the route checked who may and parsed them). */
export async function saveSettings(organisationId: string, userId: string, settings: EmailSafetySettingsView): Promise<EmailSafetySettingsView> {
	const data = {
		aiAssist: settings.aiAssist,
		linkExpansion: settings.linkExpansion,
		domainAgeLookups: settings.domainAgeLookups,
		storeDetails: settings.storeDetails,
		protectedDomains: settings.protectedDomains,
		approvedOauthAppIds: settings.approvedOauthAppIds,
		quarantineAllowed: settings.quarantineAllowed,
		storeBodies: settings.storeBodies,
		blockedSenderDomains: settings.blockedSenderDomains,
		updatedByUserId: userId,
	};
	await prisma.emailSafetySettings.upsert({ where: { organisationId }, create: { organisationId, ...data }, update: data });
	return getSettings(organisationId);
}

/** The organization's own domains: verified sign-in domains, its company email domains and the caller's own. */
export async function organisationDomains(organisationId: string, userId: string): Promise<string[]> {
	const [sso, accounts, user] = await Promise.all([
		prisma.organisationSsoDomain.findMany({ where: { organisationId, verifiedAt: { not: null } }, select: { domain: true }, take: 100 }),
		prisma.aiAccountSettings.findUnique({ where: { organisationId }, select: { emailDomains: true } }).catch(() => null),
		prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
	]);
	const own = registrableDomain(user?.email?.split("@").pop() || "");
	const all = [...sso.map((d) => d.domain), ...(accounts?.emailDomains ?? []), ...(own && !FREEMAIL_DOMAINS.has(own) ? [own] : [])];
	return Array.from(new Set(all.map((d) => registrableDomain(d)).filter(Boolean)));
}

// ---------------------------------------------------------------- reputation

const INDEX_TTL_MS = 60_000;
const indexes = new Map<string, { index: IndicatorIndex; expires: number }>();

/** The environment's threat intel, indexed once a minute per server process. */
async function indexFor(databaseConfigId: string, now = Date.now()): Promise<IndicatorIndex> {
	const hit = indexes.get(databaseConfigId);
	if (hit && hit.expires > now) return hit.index;
	const index = buildIndex(await loadIndicators(databaseConfigId));
	if (indexes.size > 200) indexes.delete(indexes.keys().next().value as string);
	indexes.set(databaseConfigId, { index, expires: now + INDEX_TTL_MS });
	return index;
}

export function reputationFrom(index: IndicatorIndex) {
	return async (values: string[]): Promise<Map<string, ReputationHit>> => {
		const out = new Map<string, ReputationHit>();
		for (const value of values) {
			const best = lookupAny(index, value).sort((a, b) => b.confidence - a.confidence)[0];
			if (best) out.set(value, { source: best.source, confidence: best.confidence });
		}
		return out;
	};
}

// ---------------------------------------------------------------- senders

async function senderSeen(databaseConfigId: string, senderHash: string): Promise<boolean> {
	const row = await prisma.emailSenderSeen.findUnique({ where: { databaseConfigId_senderHash: { databaseConfigId, senderHash } }, select: { messages: true } });
	return !!row;
}

async function recordSender(databaseConfigId: string, senderHash: string, now: Date) {
	await prisma.emailSenderSeen.upsert({
		where: { databaseConfigId_senderHash: { databaseConfigId, senderHash } },
		create: { databaseConfigId, senderHash, firstSeenAt: now, lastSeenAt: now },
		update: { messages: { increment: 1 }, lastSeenAt: now },
	});
}

// ---------------------------------------------------------------- analysis

async function contextAndDeps(scope: Scope, settings: EmailSafetySettingsView, firstTimeSender: boolean, extraOrgDomains: string[] = []): Promise<{ ctx: AnalyzeContext; deps: AnalyzeDeps }> {
	const orgDomains = Array.from(new Set([...(await organisationDomains(scope.organisationId, scope.userId)), ...extraOrgDomains.map((d) => registrableDomain(d)).filter((d) => d && !FREEMAIL_DOMAINS.has(d))]));
	const index = await indexFor(scope.databaseConfigId).catch(() => null);
	const ctx: AnalyzeContext = { orgDomains, protectedDomains: settings.protectedDomains, approvedOauthAppIds: settings.approvedOauthAppIds, firstTimeSender };
	const deps: AnalyzeDeps = {
		reputation: index
			? reputationFrom(index)
			: async () => {
					throw new Error("unavailable");
				},
		...(settings.domainAgeLookups ? { domainAge: (d: string) => domainAge(d) } : {}),
		...(settings.linkExpansion ? { expand: (stripped: string) => expandLink(scope.databaseConfigId, stripped) } : {}),
	};
	return { ctx, deps };
}

export type AnalyzeOutcome = { analysis: EmailAnalysis; threatId: string | null };

/** Checks one email for the add-in and keeps a record when it is suspicious or worse. */
export async function analyzeForAddin(scope: Scope, email: EmailInput, recipient: string | null, now = new Date()): Promise<AnalyzeOutcome> {
	const settings = await getSettings(scope.organisationId);
	const senderHash = keyedHash(scope.databaseConfigId, "sender", email.from.address);
	const seen = await senderSeen(scope.databaseConfigId, senderHash).catch(() => true);
	const { ctx, deps } = await contextAndDeps(scope, settings, !seen);
	if (settings.aiAssist) {
		deps.assist = (e, signals, links) =>
			runEmailAssist({ organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId, subjectId: keyedHash(scope.databaseConfigId, "message", email.internetMessageId || `${senderHash}|${now.toISOString()}`), email: e, signals, links });
	}
	const analysis = await analyzeEmail(email, ctx, deps, now);
	await recordSender(scope.databaseConfigId, senderHash, now).catch(() => undefined);
	const threatId = analysis.verdict === "safe" ? null : await keepThreat(scope, "addin_check", email, analysis, recipient, settings.storeDetails, now);
	if (threatId) await raiseKept(scope, threatId, "addin_check", analysis, campaignKeyFor(scope.databaseConfigId, email, analysis), now);
	return { analysis, threatId };
}

/** Checks one pasted link. Kept only when it is suspicious or worse, as hosts only. */
export async function checkLinkForAddin(scope: Scope, href: string, now = new Date()): Promise<LinkCheck | null> {
	const settings = await getSettings(scope.organisationId);
	const { ctx, deps } = await contextAndDeps(scope, settings, false);
	const result = await checkLink({ href }, ctx, deps, now);
	if (result && result.link.status !== "safe" && result.link.status !== "unchecked") {
		const reasons = result.signals.slice(0, 10).map(toReason);
		const worst = result.signals.reduce((w, s) => Math.max(w, SEVERITY_RANK[s.severity]), 0);
		const verdict = worst >= SEVERITY_RANK.critical ? "likely_social_engineering" : "suspicious";
		const campaignKey = result.link.domain ? keyedHash(scope.databaseConfigId, "campaign", result.link.domain) : null;
		const kept = await prisma.emailThreat
			.create({
				data: {
					organisationId: scope.organisationId,
					databaseConfigId: scope.databaseConfigId,
					source: "link_check",
					verdict,
					score: Math.min(100, result.signals.reduce((s, x) => s + x.points, 0)),
					headline: result.link.reason.slice(0, 300),
					reasons,
					indicators: { hosts: [result.link.host, result.link.finalHost].filter(Boolean), hashes: [], lookalikeOf: [] } as StoredIndicators,
					reporterUserId: scope.userId,
					recipientHash: mailboxKey(scope.organisationId, scope.userId),
					campaignKey,
				},
				select: { id: true },
			})
			.catch(() => null);
		if (kept) {
			const { raiseEmailThreat } = await import("./raise");
			await raiseEmailThreat(
				{ organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId },
				{ id: kept.id, source: "link_check", verdict, score: Math.min(100, result.signals.reduce((s, x) => s + x.points, 0)), headline: result.link.reason, campaignKey, maliciousLink: result.link.status === "malicious" },
				now
			);
		}
	}
	return result;
}

/** "Report this email": always kept, as reported. */
export async function reportForAddin(scope: Scope, email: EmailInput, recipient: string | null, now = new Date()): Promise<AnalyzeOutcome> {
	const settings = await getSettings(scope.organisationId);
	const senderHash = keyedHash(scope.databaseConfigId, "sender", email.from.address);
	const { ctx, deps } = await contextAndDeps(scope, settings, false);
	// The person already judged it: no AI call, the deterministic findings go with the report.
	const analysis = await analyzeEmail(email, ctx, deps, now);
	await recordSender(scope.databaseConfigId, senderHash, now).catch(() => undefined);
	const threatId = await keepThreat(scope, "addin_report", email, analysis, recipient, settings.storeDetails, now);
	if (threatId) await raiseKept(scope, threatId, "addin_report", analysis, campaignKeyFor(scope.databaseConfigId, email, analysis), now);
	return { analysis, threatId };
}

/** SHIELD: email safety — a kept email raised as an alert, and a case when it matters (raise.ts). Never throws. */
async function raiseKept(scope: Scope, id: string, source: ThreatSource, analysis: EmailAnalysis, campaignKey: string, now: Date) {
	const { raiseEmailThreat } = await import("./raise");
	await raiseEmailThreat(
		{ organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId },
		{ id, source, verdict: analysis.verdict, score: analysis.score, headline: analysis.headline, campaignKey, maliciousLink: analysis.links.some((l) => l.status === "malicious") },
		now
	);
}

const toReason = (s: { code: StoredReason["code"]; severity: StoredReason["severity"]; text: string; action: StoredReason["action"] }): StoredReason => ({ code: s.code, severity: s.severity, text: s.text, action: s.action });

/** The campaign an email belongs to: the same sender domain and the same worst link domain, per environment. */
export function campaignKeyFor(databaseConfigId: string, email: EmailInput, analysis: EmailAnalysis): string {
	const fromDomain = registrableDomain(email.from.address.split("@").pop() || "");
	const worstLink = analysis.links.filter((l) => l.status === "malicious" || l.status === "suspicious").map((l) => (l.finalHost ? registrableDomain(l.finalHost) : l.domain))[0] || "";
	return keyedHash(databaseConfigId, "campaign", worstLink || fromDomain);
}

export function indicatorsOf(email: EmailInput, analysis: EmailAnalysis): StoredIndicators {
	const hosts = new Set<string>();
	for (const l of analysis.links) {
		if (l.status === "safe") continue;
		if (l.host) hosts.add(l.host);
		if (l.finalHost) hosts.add(l.finalHost);
	}
	const hashes = email.attachments.map((a) => a.sha256?.toLowerCase()).filter((h): h is string => !!h && /^[a-f0-9]{64}$/.test(h));
	const lookalikeOf = Array.from(new Set(analysis.signals.filter((s) => s.code === "link_lookalike" || s.code === "link_homoglyph" || s.code === "sender_lookalike").map((s) => s.text.match(/of ([a-z0-9.-]+\.[a-z]{2,})\.?$/i)?.[1]).filter((v): v is string => !!v)));
	const senderDomain = registrableDomain(email.from.address.split("@").pop() || "");
	return { hosts: Array.from(hosts).slice(0, 20), hashes: hashes.slice(0, 20), lookalikeOf: lookalikeOf.slice(0, 10), ...(senderDomain ? { senderDomain } : {}) };
}

/** SHIELD: email connectors — what a connector adds to a kept email: where it was found, and the masked body only when the organization opted in. */
export type ConnectorKeep = { connectorId: string; mailboxId: string; providerMessageId: string; sealedBody: string | null };

async function keepThreat(scope: Scope, source: ThreatSource, email: EmailInput, analysis: EmailAnalysis, recipient: string | null, storeDetails: boolean, now: Date, connector?: ConnectorKeep): Promise<string | null> {
	const fromDomain = registrableDomain(email.from.address.split("@").pop() || "");
	let sealed: string | null = null;
	if (storeDetails) {
		try {
			sealed = encryptValue(JSON.stringify({ subject: email.subject.slice(0, L.subjectChars), sender: email.from.address.slice(0, 320) }));
		} catch {
			sealed = null;
		}
	}
	const messageKey = email.internetMessageId ? keyedHash(scope.databaseConfigId, "message", email.internetMessageId) : null;
	try {
		// One record per message and source: a second check of the same email updates it.
		const existing = messageKey ? await prisma.emailThreat.findFirst({ where: { databaseConfigId: scope.databaseConfigId, messageKey, source }, select: { id: true } }) : null;
		const data = {
			verdict: analysis.verdict,
			score: analysis.score,
			headline: analysis.headline.slice(0, 300),
			reasons: analysis.signals.slice(0, 15).map(toReason),
			indicators: indicatorsOf(email, analysis),
			tactic: analysis.ai.status === "ok" ? analysis.ai.tactic : null,
			aiConfidence: analysis.ai.status === "ok" ? analysis.ai.confidence : null,
			campaignKey: campaignKeyFor(scope.databaseConfigId, email, analysis),
			sealedDetails: sealed,
			...(source === "addin_report" ? { status: "reported" } : {}),
			...(connector ? { connectorId: connector.connectorId, mailboxId: connector.mailboxId, providerMessageId: connector.providerMessageId.slice(0, 512), sealedBody: connector.sealedBody } : {}),
		};
		if (existing) {
			await prisma.emailThreat.update({ where: { id: existing.id }, data });
			return existing.id;
		}
		const row = await prisma.emailThreat.create({
			data: {
				organisationId: scope.organisationId,
				databaseConfigId: scope.databaseConfigId,
				source,
				...data,
				senderHash: keyedHash(scope.databaseConfigId, "sender", email.from.address),
				senderDomainHash: fromDomain ? keyedHash(scope.databaseConfigId, "domain", fromDomain) : null,
				recipientHash: mailboxKey(scope.organisationId, recipient || scope.userId),
				messageKey,
				reporterUserId: source === "addin_report" ? scope.userId : null,
				createdAt: now,
			},
			select: { id: true },
		});
		return row.id;
	} catch {
		return null;
	}
}

/**
 * SHIELD: email connectors — one message a Microsoft 365 or Google Workspace
 * connector read, judged by the same engine as the add-in. `extraSignals`
 * are the connector's own findings (a blocked sender domain), added before
 * the verdict. The AI assist runs only when the checks scored enough for it
 * to change the verdict (THRESHOLDS.aiMinScore): connectors read every
 * message, and a safe one never reaches a model. Kept only when suspicious
 * or worse, as source "connector".
 */
export async function analyzeForConnector(
	scope: Scope,
	email: EmailInput,
	recipient: string,
	connector: Omit<ConnectorKeep, "sealedBody"> & { body: string | null },
	options: { extraSignals?: (email: EmailInput) => import("./types").Signal[] } = {},
	now = new Date()
): Promise<AnalyzeOutcome> {
	const settings = await getSettings(scope.organisationId);
	const senderHash = keyedHash(scope.databaseConfigId, "sender", email.from.address);
	const seen = await senderSeen(scope.databaseConfigId, senderHash).catch(() => true);
	const recipientDomain = recipient.split("@").pop() || "";
	const { ctx, deps } = await contextAndDeps(scope, settings, !seen, recipientDomain ? [recipientDomain] : []);
	const extra = options.extraSignals?.(email) ?? [];
	if (settings.aiAssist) {
		const { deterministicVerdict, THRESHOLDS } = await import("./analyze");
		deps.assist = (e, signals, links) =>
			deterministicVerdict([...signals, ...extra]).score >= THRESHOLDS.aiMinScore
				? runEmailAssist({ organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId, subjectId: keyedHash(scope.databaseConfigId, "message", email.internetMessageId || `${senderHash}|${now.toISOString()}`), email: e, signals, links })
				: Promise.resolve({ status: "off" } as const);
	}
	let analysis = await analyzeEmail(email, ctx, deps, now);
	if (extra.length) {
		const { deterministicVerdict, combineWithAssist, headlineFor } = await import("./analyze");
		const signals = [...extra, ...analysis.signals];
		const combined = combineWithAssist(deterministicVerdict(signals), analysis.ai);
		analysis = { ...analysis, signals, score: deterministicVerdict(signals).score, verdict: combined.verdict, aiRaised: combined.raised, headline: headlineFor(signals, analysis.links, combined.verdict) };
	}
	await recordSender(scope.databaseConfigId, senderHash, now).catch(() => undefined);
	if (analysis.verdict === "safe") return { analysis, threatId: null };
	let sealedBody: string | null = null;
	if (settings.storeBodies && connector.body) {
		try {
			sealedBody = encryptValue(connector.body.slice(0, L.bodyChars));
		} catch {
			sealedBody = null;
		}
	}
	const keep: ConnectorKeep = { connectorId: connector.connectorId, mailboxId: connector.mailboxId, providerMessageId: connector.providerMessageId, sealedBody };
	const threatId = await keepThreat(scope, "connector", email, analysis, recipient, settings.storeDetails, now, keep);
	if (threatId) await raiseKept(scope, threatId, "connector", analysis, campaignKeyFor(scope.databaseConfigId, email, analysis), now);
	return { analysis, threatId };
}

/** For tests. */
export function clearReputationCache() {
	indexes.clear();
}
