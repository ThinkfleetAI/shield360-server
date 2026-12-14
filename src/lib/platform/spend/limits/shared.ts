// SHIELD: vendor spend limits as the Budgets screen shows them. Types only and
// pure helpers: nothing here reaches a database, the network or a secret, so
// it is safe in the browser.

export type VendorLimitView = {
	id: string;
	connectorId: string;
	/** The connector type, e.g. claude_enterprise. */
	source: string;
	/** The connector type's name, e.g. "Claude Enterprise". */
	vendor: string;
	scopeType: string;
	subject: string;
	subjectName: string | null;
	amount: number | null;
	currency: string;
	period: string;
	origin: string;
	originDetail: string | null;
	spent: number | null;
	/** spent / amount as a percentage, when both are known and the amount is above 0. */
	percent: number | null;
	resetsAt: string | null;
	firstSeenAt: string;
	changedAt: string;
	syncedAt: string;
	/** The last change seen to this limit, if any. */
	lastChange: { kind: string; amountBefore: number | null; amountAfter: number | null; detectedAt: string } | null;
};

export type VendorLimitChangeView = {
	id: string;
	limitId: string;
	vendor: string;
	scopeType: string;
	subject: string;
	subjectName: string | null;
	currency: string;
	kind: "added" | "changed" | "removed";
	amountBefore: number | null;
	amountAfter: number | null;
	originBefore: string | null;
	originAfter: string | null;
	previousSyncAt: string | null;
	detectedAt: string;
};

export type VendorLimitsList = {
	limits: VendorLimitView[];
	changes: VendorLimitChangeView[];
	/** How many days of changes are listed. */
	changeDays: number;
};

export const limitPercent = (amount: number | null, spent: number | null): number | null =>
	amount === null || amount <= 0 || spent === null ? null : Math.round((spent / amount) * 1000) / 10;
