import prisma from "@/lib/prisma";
import { organisationOfConfig } from "@/lib/audit/record";
import type { AgentGuardLevel } from "@/lib/platform/collector/policy-model";
import { ORG_PLANS, PERSONAL_PLANS } from "./classify";
import { companyDomains } from "./email";
import { getAiAccountSettings, type AiAccountSettings } from "./settings";

// SHIELD: company AI accounts only — what a client needs to tell a company AI
// account from a personal or another organisation's one, on the device, at the
// moment it is used.
//
// The device policy carries it beside `personalAiAccounts` when that is warn
// or block: the approved Anthropic organisations, ChatGPT workspaces and
// Cursor teams, the company's email domains (listed, else its members'
// non-public ones, as classification uses), and the plan tiers classify.ts
// counts as personal or as an organisation's. Clients apply the same order
// classifyAccount does, so a device and the AI accounts page agree. Nothing
// here names a person: these are the company's own identifiers.
//
// tenantRestriction lists the identifiers vendors accept in their tenant
// restriction headers, and only when the policy blocks: OpenAI's
// ChatGPT-Allowed-Workspace-Id takes workspace UUIDs (a malformed one fails
// every request), Anthropic's anthropic-allowed-org-ids takes organisation
// UUIDs. An empty list sends no header: with nothing approved, a header
// would shut every account out.

export type CompanyAccounts = {
	anthropicOrgIds: string[];
	chatgptWorkspaceIds: string[];
	cursorTeamIds: string[];
	emailDomains: string[];
	personalPlans: Record<string, readonly string[]>;
	orgPlans: Record<string, readonly string[]>;
	tenantRestriction?: { anthropicOrgIds: string[]; chatgptWorkspaceIds: string[] };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Most organisation UUIDs Anthropic accepts across its header lines. */
export const MAX_ANTHROPIC_HEADER_IDS = 500;

export function companyAccountsOf(settings: AiAccountSettings, mode: AgentGuardLevel, memberEmails: readonly string[] = []): CompanyAccounts {
	const anthropicOrgIds = settings.anthropicOrgIds.map((id) => id.toLowerCase());
	const out: CompanyAccounts = {
		anthropicOrgIds,
		chatgptWorkspaceIds: [...settings.chatgptWorkspaceIds],
		cursorTeamIds: [...settings.cursorTeamIds],
		emailDomains: Array.from(companyDomains(settings, memberEmails)).sort(),
		personalPlans: { ...PERSONAL_PLANS },
		orgPlans: { ...ORG_PLANS },
	};
	if (mode === "block") {
		out.tenantRestriction = {
			anthropicOrgIds: anthropicOrgIds.filter((id) => UUID.test(id)).slice(0, MAX_ANTHROPIC_HEADER_IDS),
			chatgptWorkspaceIds: out.chatgptWorkspaceIds.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()),
		};
	}
	return out;
}

/**
 * The company accounts for an environment's organisation, or undefined when
 * the policy does nothing with accounts. Throws when the settings cannot be
 * read; the route leaves the field out then, and clients do nothing (fail
 * open), as for any other part of the policy they cannot read.
 */
export async function companyAccountsFor(databaseConfigId: string, mode: AgentGuardLevel | undefined): Promise<CompanyAccounts | undefined> {
	if (mode !== "warn" && mode !== "block") return undefined;
	const organisationId = await organisationOfConfig(databaseConfigId);
	if (!organisationId) return undefined;
	const { settings } = await getAiAccountSettings(organisationId);
	const members = settings.emailDomains.length
		? []
		: (
				await prisma.organisationUser.findMany({ where: { organisationId }, select: { user: { select: { email: true } } }, take: 5000 }).catch(() => [])
			).map((m) => m.user?.email || "");
	return companyAccountsOf(settings, mode, members);
}
