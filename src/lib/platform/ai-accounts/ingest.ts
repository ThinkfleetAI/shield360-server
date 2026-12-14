import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { encryptValue } from "@/utils/crypto";
import { organisationOfConfig } from "@/lib/audit/record";
import { parseKeyPrints } from "@/lib/platform/spend/key-hints";
import { classifyAccount, isRiskKind, type CompanyFacts } from "./classify";
import { domainOf, normaliseEmail, normaliseLogin, storedIdentifier } from "./email";
import { loadCompanyFacts } from "./facts";
import type { ReportedLike } from "./events";
import { getAccountHashKey, getAiAccountSettings, settingsFromRow, type AiAccountSettings } from "./settings";
import { parsePlanUsage, type PlanUsageReading } from "@/lib/platform/ai-plan/reading";

// SHIELD: AI account identity — turning what a collector read into a stored,
// classified reading.
//
// Account readings never reach ClickHouse or any log: the ingest route takes
// them out of the batch before anything is written, and this decides what of
// each is kept. The email is classified first (company domain or not), then
// kept in full, masked with a keyed hash, or as the hash alone, as the
// organisation's settings allow; a full personal email is encrypted. A
// reading whose account is personal or another organisation's raises the
// "personal AI account in use" alert once per reading, naming only the tool
// and the plan tier.

export { ACCOUNT_IDENTITY_EVENT, splitAccountIdentity } from "./events";
export const AI_ACCOUNT_ALERT_KIND = "ai_accounts.personal_in_use";

/** Readings older than this are deleted: person data is not kept past a year without use. */
export const AI_ACCOUNT_RETENTION_DAYS = 365;

const TOOLS = new Set(["claude-code", "codex", "cursor", "copilot"]);
const MAX_READINGS = 50;

type Attrs = Record<string, unknown>;

function str(attrs: Attrs, key: string, max = 200): string {
	const v = attrs[key];
	return typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "";
}

const SAFE_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HASH = /^[0-9a-f]{32}$/;

export type ParsedReading = {
	userName: string;
	hostName: string;
	tool: string;
	authMode: string;
	plan: string;
	billingType: string;
	orgId: string;
	orgName: string;
	email: string;
	login: string;
	/**
	 * Sent in place of the email or login when the organisation does not
	 * capture AI account emails: the email's domain and the collector's keyed
	 * hash of the identifier.
	 */
	emailDomain: string;
	identifierHash: string;
	identifierKind: "email" | "login" | "";
	keyHintHashes: string[];
	source: string;
	readerVersion: number;
	malformed: boolean;
	at: Date;
	/** SHIELD: rate-limit tier (Claude Code: default_claude_max_20x). */
	tier: string;
	/** SHIELD: Claude plan limits and extra usage, when the reading carries them. */
	planUsage: PlanUsageReading | null;
	/** SHIELD: health of the plan-usage cache: ok | no_cache | unrecognised | other_account | "". */
	planUsageStatus: string;
};

const PLAN_USAGE_STATUSES = new Set(["ok", "no_cache", "unrecognised", "other_account"]);
function planUsageStatusOf(v: unknown): string {
	return typeof v === "string" && PLAN_USAGE_STATUSES.has(v) ? v : "";
}

/** One reported reading, validated; null when it is not one. */
export function parseReading(event: ReportedLike, resource: Attrs, now = new Date()): ParsedReading | null {
	const attrs: Attrs = { ...resource, ...(event.attrs && typeof event.attrs === "object" ? (event.attrs as Attrs) : {}) };
	const tool = str(attrs, "shield360.tool.name", 32).toLowerCase();
	const userName = str(attrs, "user.name", 256);
	const hostName = str(attrs, "host.name", 256);
	if (!TOOLS.has(tool) || !userName || !hostName) return null;
	const authMode = str(attrs, "shield360.account.auth_mode", 16);
	const orgId = str(attrs, "shield360.account.org_id", 64);
	const reported = typeof event.time === "string" ? new Date(event.time) : now;
	const at = Number.isFinite(reported.getTime()) && reported.getTime() <= now.getTime() + 5 * 60_000 ? reported : now;
	const version = Number(attrs["shield360.account.reader_version"]);
	return {
		userName,
		hostName,
		tool,
		authMode: authMode === "account" || authMode === "api_key" ? authMode : "",
		plan: str(attrs, "shield360.account.plan", 64).toLowerCase().replace(/[^a-z0-9_.-]/g, ""),
		billingType: str(attrs, "shield360.account.billing_type", 64).replace(/[^A-Za-z0-9_.-]/g, ""),
		orgId: SAFE_ID.test(orgId) ? orgId : "",
		orgName: str(attrs, "shield360.account.org_name", 200),
		email: normaliseEmail(attrs["shield360.account.email"]),
		login: normaliseLogin(attrs["shield360.account.login"]),
		emailDomain: DOMAIN.test(str(attrs, "shield360.account.email_domain", 253).toLowerCase()) ? str(attrs, "shield360.account.email_domain", 253).toLowerCase() : "",
		identifierHash: HASH.test(str(attrs, "shield360.account.identifier_hash", 64)) ? str(attrs, "shield360.account.identifier_hash", 64) : "",
		identifierKind: ((k) => (k === "email" || k === "login" ? k : ""))(str(attrs, "shield360.account.identifier_kind", 8)),
		keyHintHashes: parseKeyPrints(attrs["shield360.key_fingerprints"]).map((k) => k.hintHash),
		source: str(attrs, "shield360.account.source", 200),
		readerVersion: Number.isInteger(version) && version > 0 && version < 1000 ? version : 0,
		malformed: attrs["shield360.account.malformed"] === true || attrs["shield360.account.malformed"] === "true",
		at,
		tier: str(attrs, "shield360.account.tier", 64).toLowerCase().replace(/[^a-z0-9_.-]/g, ""),
		planUsage: tool === "claude-code" ? parsePlanUsage(attrs, now) : null,
		planUsageStatus: tool === "claude-code" ? planUsageStatusOf(attrs["shield360.plan_usage.status"]) : "",
	};
}

/** What one reading is stored as. Pure, so the rules are testable without a database. */
export function storedReading(reading: ParsedReading, facts: CompanyFacts, settings: AiAccountSettings, hashKey: string) {
	const domain = reading.email ? domainOf(reading.email) : reading.emailDomain;
	const { kind, reason } = classifyAccount(
		{
			tool: reading.tool,
			authMode: reading.authMode,
			plan: reading.plan,
			orgId: reading.orgId,
			emailDomain: domain,
			login: reading.login,
			loginHash: reading.identifierKind === "login" ? reading.identifierHash : "",
			keyHintHashes: reading.keyHintHashes,
			malformed: reading.malformed,
		},
		facts
	);
	// The identifier itself is the company's when it is on a company domain,
	// or is a login holding a company Copilot seat.
	const identifierIsCompany = reading.email
		? facts.emailDomains.has(domain)
		: Boolean(reading.login && facts.copilotSeats?.has(reading.login));
	// The collector minimised it already (capture off): only its domain and
	// hash arrived, and only those are kept.
	const id =
		!reading.email && !reading.login && reading.identifierHash && reading.identifierKind
			? { kind: reading.identifierKind, domain, masked: "", hash: reading.identifierHash, full: "", stored: "hash" as const }
			: storedIdentifier({ email: reading.email, login: reading.login }, identifierIsCompany, settings, hashKey);
	const accountKey =
		id.hash ||
		(reading.authMode === "api_key" && reading.keyHintHashes[0]
			? `key:${reading.keyHintHashes[0]}`
			: `${reading.authMode || "none"}:${reading.orgId || "-"}:${reading.plan || "-"}`);
	return {
		accountKey: accountKey.slice(0, 128),
		authMode: reading.authMode,
		planTier: reading.plan,
		billingType: reading.billingType,
		vendorOrgId: reading.orgId,
		// A personal Claude organisation is named after its owner's email.
		vendorOrgName: kind === "company" ? reading.orgName : "",
		identifierKind: id.kind,
		emailDomain: id.kind === "email" ? id.domain : "",
		identifierMasked: id.masked,
		identifierHash: id.hash,
		identifierFull: id.full ? encryptValue(id.full) : null,
		identifierStored: id.stored,
		keyHintHashes: reading.keyHintHashes.slice(0, 10),
		accountKind: kind,
		kindReason: reason,
		source: reading.source,
		readerVersion: reading.readerVersion,
		malformed: reading.malformed,
	};
}

export type RecordDeps = {
	organisationOf: (tenantId: string) => Promise<string | null>;
	settingsOf: (organisationId: string | null) => Promise<AiAccountSettings>;
	hashKeyOf: (organisationId: string | null) => Promise<string>;
	factsOf: (tenantId: string, organisationId: string | null, settings: AiAccountSettings) => Promise<CompanyFacts>;
	emit: (input: import("@/lib/alerts/emit").AlertEventInput) => Promise<void>;
	now: () => Date;
	/** SHIELD: stores a Claude plan-usage reading (lib/platform/ai-plan). */
	recordPlanUsage?: (input: { tenantId: string; organisationId: string | null; reading: ParsedReading }) => Promise<void>;
};

const defaultDeps: RecordDeps = {
	organisationOf: async (tenantId) => (await organisationOfConfig(tenantId).catch(() => undefined)) ?? null,
	settingsOf: async (organisationId) => (organisationId ? (await getAiAccountSettings(organisationId)).settings : settingsFromRow(null)),
	hashKeyOf: async (organisationId) => (organisationId ? getAccountHashKey(organisationId) : ""),
	factsOf: (tenantId, organisationId, settings) => loadCompanyFacts(tenantId, organisationId, settings),
	emit: async (input) => (await import("@/lib/alerts/emit")).emitAlertEvent(input),
	now: () => new Date(),
	recordPlanUsage: async (input) => (await import("@/lib/platform/ai-plan/ingest")).recordPlanUsage(input),
};

const lastPrune = new Map<string, number>();

/** Delete readings not seen for a year, at most once an hour per environment. */
export async function pruneAccountIdentities(tenantId: string, now = new Date()): Promise<number> {
	const last = lastPrune.get(tenantId) ?? 0;
	if (now.getTime() - last < 60 * 60_000) return 0;
	lastPrune.set(tenantId, now.getTime());
	const cutoff = new Date(now.getTime() - AI_ACCOUNT_RETENTION_DAYS * 86_400_000);
	const { count } = await prisma.aiAccountIdentity.deleteMany({ where: { databaseConfigId: tenantId, lastSeenAt: { lt: cutoff } } });
	return count;
}

/** Store the account readings a machine reported. Returns how many were kept. */
export async function recordAccountIdentities(
	input: { tenantId: string; collectorId: string; resource: Attrs; events: ReportedLike[] },
	deps: RecordDeps = defaultDeps
): Promise<number> {
	if (!input.events.length) return 0;
	const now = deps.now();
	const readings = input.events
		.slice(0, MAX_READINGS)
		.map((e) => parseReading(e, input.resource, now))
		.filter((r): r is ParsedReading => r !== null);
	if (!readings.length) return 0;

	const organisationId = await deps.organisationOf(input.tenantId);
	const settings = await deps.settingsOf(organisationId);
	const [hashKey, facts] = await Promise.all([
		deps.hashKeyOf(organisationId).catch(() => ""),
		deps.factsOf(input.tenantId, organisationId, settings),
	]);

	let kept = 0;
	for (const reading of readings) {
		const data = storedReading(reading, facts, settings, hashKey);
		const where = {
			databaseConfigId_userName_hostName_tool_accountKey: {
				databaseConfigId: input.tenantId,
				userName: reading.userName,
				hostName: reading.hostName,
				tool: reading.tool,
				accountKey: data.accountKey,
			},
		};
		const row = await prisma.aiAccountIdentity.upsert({
			where,
			create: {
				databaseConfigId: input.tenantId,
				collectorId: input.collectorId,
				userName: reading.userName,
				hostName: reading.hostName,
				tool: reading.tool,
				...data,
				firstSeenAt: reading.at,
				lastSeenAt: reading.at,
			},
			update: { ...data, collectorId: input.collectorId, lastSeenAt: reading.at },
			select: { id: true, accountKind: true, alertedAt: true },
		});
		kept++;
		// SHIELD: plan-usage health. ok → unrecognised is claimed atomically, so it alerts once.
		if (reading.planUsageStatus) {
			await planUsageHealth(row.id, organisationId, input.tenantId, reading, deps).catch(() => undefined);
		}
		if (organisationId && isRiskKind(row.accountKind) && !row.alertedAt) {
			await alertOnce(row.id, organisationId, input.tenantId, reading, row.accountKind, deps);
		}
		// SHIELD: plan limits and extra usage. Never fails the account reading.
		if (reading.planUsage && deps.recordPlanUsage) {
			await deps.recordPlanUsage({ tenantId: input.tenantId, organisationId, reading }).catch(() => undefined);
		}
	}
	await pruneAccountIdentities(input.tenantId, now).catch(() => 0);
	return kept;
}

/** SHIELD: records the cache's health; alerts when a machine that read it fine stops recognising it. */
async function planUsageHealth(id: string, organisationId: string | null, tenantId: string, reading: ParsedReading, deps: RecordDeps) {
	const status = reading.planUsageStatus;
	if (status === "unrecognised") {
		const flipped = await prisma.aiAccountIdentity.updateMany({ where: { id, planUsageStatus: "ok" }, data: { planUsageStatus: status, rateLimitTier: reading.tier } });
		if (flipped.count && organisationId) {
			const m = getMessage();
			await deps.emit({
				organisationId,
				databaseConfigId: tenantId,
				kind: AI_PLAN_UNRECOGNISED_KIND,
				severity: "warning",
				title: m.AI_PLAN_ALERT_UNRECOGNISED_TITLE,
				body: m.AI_PLAN_ALERT_UNRECOGNISED_BODY,
				link: "/costs?tab=subscriptions",
				dedupeKey: `ai-plan:unrecognised:${id}`,
				attributes: { tool: reading.tool, readerVersion: reading.readerVersion },
			});
			return;
		}
	}
	await prisma.aiAccountIdentity.updateMany({ where: { id }, data: { planUsageStatus: status, rateLimitTier: reading.tier } });
}

export const AI_PLAN_UNRECOGNISED_KIND = "ai_plan.reader_unrecognised";

const TOOL_LABELS: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor", copilot: "GitHub Copilot" };

export function toolLabel(tool: string): string {
	return TOOL_LABELS[tool] || tool;
}

async function alertOnce(id: string, organisationId: string, tenantId: string, reading: ParsedReading, kind: string, deps: RecordDeps) {
	// Claimed first, so two pods ingesting the same reading alert once.
	const claimed = await prisma.aiAccountIdentity.updateMany({ where: { id, alertedAt: null }, data: { alertedAt: deps.now() } });
	if (!claimed.count) return;
	const m = getMessage();
	const plan = reading.plan || m.AI_ACCOUNTS_PLAN_UNKNOWN;
	await deps.emit({
		organisationId,
		databaseConfigId: tenantId,
		kind: AI_ACCOUNT_ALERT_KIND,
		severity: "warning",
		// Tool and plan tier only: never the email, the person or the machine.
		title: kind === "other_org" ? m.AI_ACCOUNTS_ALERT_TITLE_OTHER_ORG(toolLabel(reading.tool), plan) : m.AI_ACCOUNTS_ALERT_TITLE(toolLabel(reading.tool), plan),
		body: m.AI_ACCOUNTS_ALERT_BODY(toolLabel(reading.tool), plan),
		link: "/visibility/ai-accounts",
		dedupeKey: `ai-accounts:${id}`,
		attributes: { tool: reading.tool, plan: reading.plan, accountKind: kind },
	});
}

/** For tests: forget prune timestamps. */
export function resetAccountIdentityPrune() {
	lastPrune.clear();
}

