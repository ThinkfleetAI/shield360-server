// SHIELD: AI app firewall — a route's AI app settings in the console (WAF &
// RASP → WAF, per route), delivered in edgeWaf.routes[<route>].aiApp and
// applied by Edge (cli/internal/edge/ai_app.go). Checked here as strictly as
// Edge checks them, so what is saved is what Edge applies. Browser-safe.

// Edge's monitor | block, as waf-settings.ts has them (kept here so the two
// modules do not import each other).
const EDGE_WAF_MODES = ["monitor", "block"] as const;
type EdgeWafMode = (typeof EDGE_WAF_MODES)[number];

/** A route's AI app overrides. null keeps the instance's own file. */
export type EdgeAIAppSettings = {
	/** null: as the file says (off when the file has no ai_app). */
	enabled: boolean | null;
	mode: EdgeWafMode | null;
	/** Empty: the file's, or Edge's defaults. */
	promptFields: string[];
	injection: boolean | null;
	sensitiveData: boolean | null;
	/** 0 removes a limit; null keeps the file's. */
	maxPromptChars: number | null;
};

export const AI_APP_DEFAULT_FIELDS = ["prompt", "message", "input", "query", "question", "messages.*.content"];
export const MAX_AI_APP_FIELDS = 32;
export const MAX_AI_APP_PROMPT_CHARS = 1_000_000;

const FIELD = /^(\*|[A-Za-z0-9_-]{1,64})(\.(\*|[A-Za-z0-9_-]{1,64})){0,7}$/;
export const isPromptField = (f: string) => FIELD.test(f);

export const emptyAIApp = (): EdgeAIAppSettings => ({ enabled: null, mode: null, promptFields: [], injection: null, sensitiveData: null, maxPromptChars: null });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optBool = (v: unknown): boolean | null | undefined => (v === undefined || v === null ? null : typeof v === "boolean" ? v : undefined);

/** Parses stored or submitted settings; null when anything is invalid. */
export function parseAIApp(v: unknown): EdgeAIAppSettings | null {
	if (!isObject(v)) return null;
	const out = emptyAIApp();
	for (const key of ["enabled", "injection", "sensitiveData"] as const) {
		const b = optBool(v[key]);
		if (b === undefined) return null;
		out[key] = b;
	}
	if (v.mode !== undefined && v.mode !== null) {
		if (!(EDGE_WAF_MODES as readonly unknown[]).includes(v.mode)) return null;
		out.mode = v.mode as EdgeWafMode;
	}
	if (v.promptFields !== undefined && v.promptFields !== null) {
		if (!Array.isArray(v.promptFields) || v.promptFields.length > MAX_AI_APP_FIELDS) return null;
		for (const f of v.promptFields) {
			if (typeof f !== "string" || !isPromptField(f)) return null;
		}
		out.promptFields = [...new Set(v.promptFields as string[])];
	}
	if (v.maxPromptChars !== undefined && v.maxPromptChars !== null) {
		const n = v.maxPromptChars;
		if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > MAX_AI_APP_PROMPT_CHARS) return null;
		out.maxPromptChars = n as number;
	}
	return out;
}

/** True when nothing is overridden. */
export const aiAppIsEmpty = (a: EdgeAIAppSettings) =>
	a.enabled === null && !a.mode && !a.promptFields.length && a.injection === null && a.sensitiveData === null && a.maxPromptChars === null;

/** The aiApp entry for Edge, or undefined when nothing is set. */
export function aiAppForEdge(a: EdgeAIAppSettings | null): Record<string, unknown> | undefined {
	if (!a || aiAppIsEmpty(a)) return undefined;
	return {
		...(a.enabled !== null ? { enabled: a.enabled } : {}),
		...(a.mode ? { mode: a.mode } : {}),
		...(a.promptFields.length ? { promptFields: a.promptFields } : {}),
		...(a.injection !== null ? { injection: a.injection } : {}),
		...(a.sensitiveData !== null ? { sensitiveData: a.sensitiveData } : {}),
		...(a.maxPromptChars !== null ? { maxPromptChars: a.maxPromptChars } : {}),
	};
}
