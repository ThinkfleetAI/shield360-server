import prisma from "@/lib/prisma";
import { decryptValue } from "@/utils/crypto";
import { readCollector } from "@/lib/platform/collector/queries";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { VENDOR_KEYS_TABLE, VENDOR_SEATS_TABLE } from "@/lib/platform/spend/table-details";
import type { CompanyFacts } from "./classify";
import { collectorIdentifierHash, companyDomains } from "./email";
import type { AiAccountSettings } from "./settings";

// SHIELD: AI account identity — what the organisation counts as its own, for
// one environment: the administrator's approved lists, the domains of the
// organisation's own members when no domain is listed, the GitHub logins the
// Copilot connector says hold a company seat, and the hint hashes of the
// company's vendor keys.

export type FactsDeps = {
	copilotSeats: (tenantId: string) => Promise<string[]>;
	/** The environment's guard fingerprint key, which collectors hash logins with; "" when there is none. */
	fingerprintKey: (tenantId: string) => Promise<string>;
	companyKeyHashes: (tenantId: string) => Promise<string[]>;
	memberEmails: (organisationId: string) => Promise<string[]>;
};

const defaultDeps: FactsDeps = {
	copilotSeats: (tenantId) =>
		readCollector<{ user: string }>(
			`SELECT DISTINCT lower(user) AS user FROM ${VENDOR_SEATS_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND source = 'github_copilot' AND user != ''`,
			tenantId
		)
			.then((rows) => rows.map((r) => r.user))
			.catch(() => []),
	companyKeyHashes: (tenantId) =>
		readCollector<{ hint_hash: string }>(
			`SELECT DISTINCT hint_hash FROM ${VENDOR_KEYS_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND hint_hash != ''`,
			tenantId
		)
			.then((rows) => rows.map((r) => r.hint_hash))
			.catch(() => []),
	fingerprintKey: async (tenantId) => {
		const row = await prisma.collectorPolicy.findUnique({ where: { databaseConfigId: tenantId }, select: { guardFingerprintKey: true } }).catch(() => null);
		return row?.guardFingerprintKey ? decryptValue(row.guardFingerprintKey, { logErrors: false }) : "";
	},
	memberEmails: async (organisationId) =>
		(
			await prisma.organisationUser.findMany({
				where: { organisationId },
				select: { user: { select: { email: true } } },
				take: 5000,
			})
		).map((m) => m.user?.email || ""),
};

// companyDomains lives with the email rules, so the device policy can use it
// without this file's ClickHouse reads.
export { companyDomains };

/**
 * Copilot seat holders as GitHub logins. The connector keeps a seat's email
 * when GitHub shares one and its login otherwise; a list with no logins in it
 * cannot judge a login, so it reads as no list.
 */
export function copilotLogins(users: readonly string[]): Set<string> | null {
	const logins = users.map((u) => u.trim().toLowerCase()).filter((u) => u && !u.includes("@"));
	return logins.length ? new Set(logins) : null;
}

export async function loadCompanyFacts(
	tenantId: string,
	organisationId: string | null,
	settings: AiAccountSettings,
	deps: FactsDeps = defaultDeps
): Promise<CompanyFacts> {
	const [seats, keys, members, fingerprintKey] = await Promise.all([
		deps.copilotSeats(tenantId),
		deps.companyKeyHashes(tenantId),
		organisationId && !settings.emailDomains.length ? deps.memberEmails(organisationId).catch(() => []) : Promise.resolve([]),
		deps.fingerprintKey(tenantId).catch(() => ""),
	]);
	const logins = copilotLogins(seats);
	return {
		anthropicOrgIds: new Set(settings.anthropicOrgIds.map((id) => id.toLowerCase())),
		chatgptWorkspaceIds: new Set(settings.chatgptWorkspaceIds),
		cursorTeamIds: new Set(settings.cursorTeamIds),
		emailDomains: companyDomains(settings, members),
		copilotSeats: logins,
		copilotSeatHashes: logins && fingerprintKey ? new Set(Array.from(logins).map((l) => collectorIdentifierHash(fingerprintKey, "login", l))) : null,
		companyKeyHashes: keys.length ? new Set(keys) : null,
	};
}
