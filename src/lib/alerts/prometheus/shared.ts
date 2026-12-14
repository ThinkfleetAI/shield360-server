// SHIELD: alerts as code — what the Prometheus rule import and export
// screens share with the server. Nothing here reaches a database, the
// network or a secret, so it is safe in the browser.

/** One rule of a Prometheus rule file: what it imports as, or why it cannot. */
export type PromPreviewItem = {
	/** Its position in the file, counted across groups; import names rules by it. */
	index: number;
	group: string;
	alert: string;
	ok: boolean;
	name?: string;
	type?: string;
	summary?: string;
	/** Where the mapping is close but not exact, or something in the rule is not kept. */
	notes: string[];
	reason?: string;
};

export type PromPreview = { items: PromPreviewItem[]; importable: number };

export type PromImportResult = {
	created: { index: number; id: string; name: string }[];
	failed: { index: number; alert: string; reason: string }[];
};

/** The largest rule file the screens send (the server checks it again). */
export const PROM_RULE_FILE_MAX_KB = 256;
