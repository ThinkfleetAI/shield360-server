import type { AccountRow } from "./read";
import { summariseAccounts, type AccountSummary } from "./read";
import { MASK_CHAR } from "./email";

// SHIELD: AI account identity — what the evidence package carries: counts by
// kind and tool, and one row per reading with the tool, plan tier, kind,
// masked identifier and a short account reference. Never a person's name, a
// computer's name or a full email: an auditor sees that personal accounts were
// found and handled, not who held them.

export type AccountEvidenceRow = {
	tool: string;
	planTier: string;
	kind: string;
	reason: string;
	/** Masked only (j•••@gmail.com), or "". */
	identifier: string;
	accountRef: string;
	firstSeenAt: string;
	lastSeenAt: string;
};

export type AccountEvidence = { summary: AccountSummary; accounts: AccountEvidenceRow[] };

const MASKED = new RegExp(`^[^@\\s]${MASK_CHAR}{3}(@[a-z0-9.-]+)?$`);

/** Only a masked identifier passes; a full one (a company email) is reduced to its mask. */
export function maskedOnly(identifier: string): string {
	if (!identifier) return "";
	if (MASKED.test(identifier)) return identifier;
	const at = identifier.lastIndexOf("@");
	return at > 0 ? `${identifier[0]}${MASK_CHAR.repeat(3)}${identifier.slice(at)}` : `${identifier[0]}${MASK_CHAR.repeat(3)}`;
}

export function accountsEvidence(rows: readonly AccountRow[]): AccountEvidence {
	return {
		summary: summariseAccounts(rows),
		accounts: rows.map((r) => ({
			tool: r.tool,
			planTier: r.planTier,
			kind: r.kind,
			reason: r.reason,
			identifier: maskedOnly(r.identifier),
			accountRef: r.accountRef,
			firstSeenAt: r.firstSeenAt,
			lastSeenAt: r.lastSeenAt,
		})),
	};
}

const cell = (value: string) => (/[",\n\r]/.test(value) || /^[=+\-@\t]/.test(value) ? `"${value.replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"` : value);

export function accountsCsv(evidence: AccountEvidence): string {
	const head = ["tool", "plan_tier", "kind", "reason", "identifier_masked", "account_ref", "first_seen", "last_seen"];
	const lines = evidence.accounts.map((a) =>
		[a.tool, a.planTier, a.kind, a.reason, a.identifier, a.accountRef, a.firstSeenAt, a.lastSeenAt].map(cell).join(",")
	);
	return [head.join(","), ...lines].join("\n") + "\n";
}
