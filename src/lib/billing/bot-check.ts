import { isCloudEdition } from "@/lib/edition";

// SHIELD: Shield360 Bot Check — the neutral extension point for the plan's
// Bot Check allowances: sites per organisation and siteverify calls a month.
// Only the hosted SaaS has them (lib/base316/bot-check.ts), read from the
// organization's Base316 entitlements. Everywhere else — the community
// edition, a self-hosted install under licence — there is no view, no refusal
// and every call is allowed, without loading any billing code.
//
// Never throws, and fails open: when the plan or the counts cannot be read,
// nothing is refused.

/** The code a route answers with when a site is beyond the plan's sites. */
export const BOT_CHECK_LIMIT_CODE = "bot_check_limit";

export type BotCheckAllowanceView = {
	/** Sites across the organization's environments; limit null is unlimited. */
	sites: { used: number; limit: number | null };
	/** This month's siteverify calls; null when unlimited. */
	checks: {
		used: number;
		allowed: number;
		/** Past the allowance: alerted, still answered. */
		over: boolean;
		/** Past the hard ceiling: siteverify answers 429. */
		refused: boolean;
		/** When counting starts again (the next calendar month, UTC). */
		resetsAt: string;
	} | null;
};

export type BotCheckCharge = { allowed: true } | { allowed: false; retryAfter: number };

const ALLOWED: BotCheckCharge = { allowed: true };

async function hosted() {
	if (!isCloudEdition()) return null;
	return import("@/lib/base316/bot-check");
}

/** What the plan includes and what is used, or null when nothing is limited. */
export async function botCheckAllowance(organisationId: string | null | undefined): Promise<BotCheckAllowanceView | null> {
	try {
		const impl = await hosted();
		return impl && organisationId ? await impl.allowanceView(organisationId) : null;
	} catch {
		return null;
	}
}

/** A 402 with an upgrade when the organisation already has the plan's sites; else null. */
export async function refuseExtraBotCheckSite(organisationId: string | null | undefined): Promise<Response | null> {
	try {
		const impl = await hosted();
		return impl && organisationId ? await impl.refuseExtraSite(organisationId) : null;
	} catch {
		return null;
	}
}

/** Counts one siteverify call with a site's secret; refused only above the plan's hard ceiling. */
export async function chargeBotCheckVerification(databaseConfigId: string): Promise<BotCheckCharge> {
	try {
		const impl = await hosted();
		return impl ? await impl.chargeVerification(databaseConfigId) : ALLOWED;
	} catch {
		return ALLOWED;
	}
}
