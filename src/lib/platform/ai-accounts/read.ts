import prisma from "@/lib/prisma";
import { decryptValue } from "@/utils/crypto";
import { organisationOfConfig } from "@/lib/audit/record";
import { loadUsageGroups, priceGroup } from "@/lib/platform/collector/cost";
import { loadModelPrices } from "@/lib/platform/collector/pricing";
import { classifyAccount, isRiskKind, type AccountKind, type CompanyFacts } from "./classify";
import { loadCompanyFacts } from "./facts";
import { getAiAccountSettings, settingsFromRow } from "./settings";

// SHIELD: AI account identity — the readings, as every screen, scan and
// evidence check sees them. Classification is re-run against the
// organisation's current settings, so approving an organisation takes effect
// at once rather than at each machine's next report. Full identifiers are
// never read here: a company identifier is shown in full only when it was
// kept in full, and a personal one only through the audited reveal.

export type AccountRow = {
	id: string;
	userName: string;
	hostName: string;
	tool: string;
	authMode: string;
	planTier: string;
	vendorOrgId: string;
	vendorOrgName: string;
	kind: AccountKind;
	reason: string;
	identifierKind: string;
	/** What may be shown without a reveal: the full company identifier, else the masked form, else "". */
	identifier: string;
	/** Whether the full identifier is kept and needs a reveal to see. */
	revealable: boolean;
	identifierStored: string;
	/** Same keyed hash = same account, across machines. Truncated for display. */
	accountRef: string;
	firstSeenAt: string;
	lastSeenAt: string;
	/** Spend at list rates from this person's sessions of this tool on this machine, in the window. */
	listSpend: number;
	responses: number;
};

type StoredRow = {
	id: string;
	userName: string;
	hostName: string;
	tool: string;
	authMode: string;
	planTier: string;
	vendorOrgId: string;
	vendorOrgName: string;
	identifierKind: string;
	emailDomain: string;
	identifierMasked: string;
	identifierHash: string;
	identifierFull: string | null;
	identifierStored: string;
	keyHintHashes: string[];
	accountKind: string;
	kindReason: string;
	malformed: boolean;
	firstSeenAt: Date;
	lastSeenAt: Date;
};

/** Re-run the classification for a stored reading. Copilot logins are not kept unmasked, so their kind stands as read. */
export function reclassify(row: StoredRow, facts: CompanyFacts): { kind: AccountKind; reason: string } {
	if (row.tool === "copilot" && row.authMode !== "api_key") {
		return { kind: (row.accountKind as AccountKind) || "unknown", reason: row.kindReason };
	}
	return classifyAccount(
		{
			tool: row.tool,
			authMode: row.authMode,
			plan: row.planTier,
			orgId: row.vendorOrgId,
			emailDomain: row.emailDomain,
			login: "",
			keyHintHashes: row.keyHintHashes,
			malformed: row.malformed,
		},
		facts
	);
}

export function shownIdentifier(row: Pick<StoredRow, "identifierStored" | "identifierMasked" | "identifierFull">, kind: AccountKind, fullText: string) {
	// A company identifier kept in full is a work identity and shown as such.
	if (kind === "company" && row.identifierStored === "full" && fullText) return { identifier: fullText, revealable: false };
	return { identifier: row.identifierMasked, revealable: row.identifierStored === "full" && Boolean(row.identifierFull) };
}

export type ListOptions = {
	userName?: string;
	hostName?: string;
	/** Only personal and other-organisation accounts. */
	riskOnly?: boolean;
	window?: { start: Date; end: Date };
	limit?: number;
};

export type ListDeps = {
	decrypt: (value: string) => string;
	spend: (tenantId: string, window: { start: Date; end: Date }) => Promise<Map<string, { listSpend: number; responses: number }>>;
};

export const spendKey = (userName: string, hostName: string, tool: string) => `${userName}\u0000${hostName}\u0000${tool}`;

async function spendByReading(tenantId: string, window: { start: Date; end: Date }) {
	const [rows, prices] = await Promise.all([loadUsageGroups(window, tenantId, "host_name"), loadModelPrices(tenantId)]);
	const out = new Map<string, { listSpend: number; responses: number }>();
	for (const row of rows) {
		const key = spendKey(String(row.user_name ?? ""), String(row.label ?? ""), String(row.tool ?? ""));
		const entry = out.get(key) ?? { listSpend: 0, responses: 0 };
		entry.listSpend += priceGroup(row, prices).apiEquivalentCost;
		entry.responses += Number(row.responses) || 0;
		out.set(key, entry);
	}
	return out;
}

const defaultListDeps: ListDeps = {
	decrypt: (value) => decryptValue(value, { logErrors: false }),
	spend: (tenantId, window) => spendByReading(tenantId, window).catch(() => new Map()),
};

export async function factsForTenant(tenantId: string) {
	const organisationId = (await organisationOfConfig(tenantId).catch(() => undefined)) ?? null;
	const settings = organisationId ? (await getAiAccountSettings(organisationId)).settings : settingsFromRow(null);
	return { organisationId, settings, facts: await loadCompanyFacts(tenantId, organisationId, settings) };
}

export async function listAccountIdentities(
	tenantId: string,
	options: ListOptions = {},
	deps: ListDeps = defaultListDeps,
	facts?: CompanyFacts
): Promise<AccountRow[]> {
	const where: Record<string, unknown> = { databaseConfigId: tenantId };
	if (options.userName) where.userName = options.userName;
	if (options.hostName) where.hostName = options.hostName;
	const [stored, resolved] = await Promise.all([
		prisma.aiAccountIdentity.findMany({ where, orderBy: { lastSeenAt: "desc" }, take: Math.min(options.limit ?? 2000, 5000) }),
		facts ? Promise.resolve(facts) : factsForTenant(tenantId).then((f) => f.facts),
	]);
	const window = options.window ?? { start: new Date(Date.now() - 30 * 86_400_000), end: new Date() };
	const spend = stored.length ? await deps.spend(tenantId, window) : new Map();

	const rows: AccountRow[] = [];
	for (const row of stored as StoredRow[]) {
		const { kind, reason } = reclassify(row, resolved);
		if (options.riskOnly && !isRiskKind(kind)) continue;
		const full = kind === "company" && row.identifierStored === "full" && row.identifierFull ? deps.decrypt(row.identifierFull) : "";
		const shown = shownIdentifier(row, kind, full);
		const money = spend.get(spendKey(row.userName, row.hostName, row.tool));
		rows.push({
			id: row.id,
			userName: row.userName,
			hostName: row.hostName,
			tool: row.tool,
			authMode: row.authMode,
			planTier: row.planTier,
			vendorOrgId: row.vendorOrgId,
			vendorOrgName: kind === "company" ? row.vendorOrgName : "",
			kind,
			reason,
			identifierKind: row.identifierKind,
			identifier: shown.identifier,
			revealable: shown.revealable,
			identifierStored: row.identifierStored,
			accountRef: row.identifierHash ? row.identifierHash.slice(0, 8) : "",
			firstSeenAt: row.firstSeenAt.toISOString(),
			lastSeenAt: row.lastSeenAt.toISOString(),
			listSpend: Math.round((money?.listSpend ?? 0) * 100) / 100,
			responses: money?.responses ?? 0,
		});
	}
	return rows;
}

export type AccountSummary = {
	total: number;
	company: number;
	personal: number;
	otherOrg: number;
	unknown: number;
	/** People with at least one personal or other-organisation account. */
	riskPeople: number;
	riskMachines: number;
	byTool: Record<string, { personal: number; otherOrg: number }>;
};

export function summariseAccounts(rows: readonly Pick<AccountRow, "kind" | "userName" | "hostName" | "tool">[]): AccountSummary {
	const people = new Set<string>();
	const machines = new Set<string>();
	const byTool: AccountSummary["byTool"] = {};
	const out: AccountSummary = { total: rows.length, company: 0, personal: 0, otherOrg: 0, unknown: 0, riskPeople: 0, riskMachines: 0, byTool };
	for (const row of rows) {
		if (row.kind === "company") out.company++;
		else if (row.kind === "personal") out.personal++;
		else if (row.kind === "other_org") out.otherOrg++;
		else out.unknown++;
		if (isRiskKind(row.kind)) {
			people.add(row.userName.toLowerCase());
			machines.add(row.hostName.toLowerCase());
			const t = (byTool[row.tool] ??= { personal: 0, otherOrg: 0 });
			if (row.kind === "personal") t.personal++;
			else t.otherOrg++;
		}
	}
	out.riskPeople = people.size;
	out.riskMachines = machines.size;
	return out;
}

/** The full identifier of one reading, for the audited reveal. Null when it is not kept in full. */
export async function revealIdentifier(tenantId: string, id: string, decrypt: ListDeps["decrypt"] = defaultListDeps.decrypt) {
	const row = await prisma.aiAccountIdentity.findFirst({
		where: { id, databaseConfigId: tenantId },
		select: { id: true, identifierFull: true, identifierStored: true, identifierKind: true, tool: true },
	});
	if (!row) return { found: false as const };
	if (row.identifierStored !== "full" || !row.identifierFull) return { found: true as const, value: null, tool: row.tool };
	return { found: true as const, value: decrypt(row.identifierFull), kind: row.identifierKind, tool: row.tool };
}
