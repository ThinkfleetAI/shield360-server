// Deciding what a later change to agent-written lines means.
//
// A person touching lines an agent wrote is not always a fix: it is also how a
// feature grows and how a file gets refactored. So a rework event carries a
// confidence tier, and the report never presents the low tier as "had to fix".
//
//   high    the change reverts the agent's work
//   medium  the commit says it is a fix, or references an issue
//   low     the lines changed, and nothing says why (churn)
//
// Who made the change matters as much as why. A commit is attributed to an
// agent when its own SHA was seen by a hook, or when at least half of the
// lines it adds carry fingerprints an agent produced; otherwise to a person.

export type ReworkTier = "high" | "medium" | "low";
export type ReworkSignal = "revert" | "fix_message" | "issue_ref" | "churn";
export type AuthorKind = "agent" | "human";

export const REWORK_TIERS: ReworkTier[] = ["high", "medium", "low"];

const REVERT = /^\s*revert\b|\breverts?\s+(commit|"|')/i;
const FIX_WORDS =
	/\b(fix|fixes|fixed|fixing|bug|bugfix|hotfix|regression|broken|repair|repairs|crash|crashes|incorrect|wrong|oops|typo|fail|fails|failing|failure|leak|timeout|n\+1|slow)\b/i;
const ISSUE_REF = /(^|[\s(])#\d+\b|\b[A-Z][A-Z0-9]+-\d+\b/;

export type ReworkInput = {
	/** The commit message, first line first. */
	message: string;
	/** Hours between the earliest matched agent write and the commit. */
	hoursSinceAiWrite: number;
	/** Changes to agent lines older than this are evolution, not rework. */
	windowDays: number;
};

export type ReworkVerdict = { tier: ReworkTier; signal: ReworkSignal };

export function classifyRework(input: ReworkInput): ReworkVerdict | null {
	if (!Number.isFinite(input.hoursSinceAiWrite) || input.hoursSinceAiWrite < 0) return null;
	if (input.hoursSinceAiWrite > input.windowDays * 24) return null;
	const message = input.message || "";
	if (REVERT.test(message)) return { tier: "high", signal: "revert" };
	if (FIX_WORDS.test(message)) return { tier: "medium", signal: "fix_message" };
	if (ISSUE_REF.test(message)) return { tier: "medium", signal: "issue_ref" };
	return { tier: "low", signal: "churn" };
}

export type AuthorInput = {
	/** A hook saw this commit happen inside an agent session. */
	shaSeenByHook: boolean;
	/** Added lines whose fingerprint an agent produced, and all added lines that could be fingerprinted. */
	addedMatched: number;
	addedFingerprinted: number;
};

export const AGENT_AUTHOR_SHARE = 0.5;

export function classifyAuthor(input: AuthorInput): AuthorKind {
	if (input.shaSeenByHook) return "agent";
	if (input.addedFingerprinted > 0 && input.addedMatched / input.addedFingerprinted >= AGENT_AUTHOR_SHARE) {
		return "agent";
	}
	return "human";
}

/** The first line of a commit message, bounded, for a table cell. */
export function commitTitle(message: string, max = 200): string {
	const first = (message || "").split("\n")[0].trim();
	return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}
