import type { AiVerdict, ResponseGroup, ResponseTrigger, StoredVerdict } from "@/lib/platform/response-rules/shared";

// SHIELD: response rules — the AI judge. It reads the window summary of one
// target that tripped a rule (counts and labels only: never a request, a
// header, a body or a person) and answers whether it is an attack. It runs
// in the scheduled evaluation, never in the request path, and at most a few
// times per environment per run.
//
// It runs through the AI analyst (runAnalystTask): the organisation's
// analyst switch, its model, the plan allowance and the organisation's own
// budget and hourly cap all apply, and every run is recorded and metered. A
// refusal, a failure or an answer that cannot be read is "unavailable", and
// an unavailable verdict never blocks: the rule's own action applies.

export const JUDGE_SYSTEM_PROMPT = `You are the AI judge of Shield360 response rules. A rule watching an application's edge traffic tripped for one target (a client address, a network owner or an agent key). You get only aggregate counts for a short window, never request contents.

Decide whether the target's traffic in the window is an attack or abuse (scanning, brute force, credential stuffing, scraping, denial of service, exploitation attempts, runaway agent spend) rather than legitimate use (a busy customer, a health check, a load test announced by its owner, a search engine crawler).

Be conservative: a wrong block cuts a real user off. High request volume alone is weak evidence; firewall matches, many distinct missing paths, bursts of authentication failures and a scanner or tool client kind are stronger.

Answer with one JSON object and nothing else:
{"isAttack": true|false, "confidence": <number from 0 to 1>, "category": "<MITRE ATT&CK technique id such as T1595.002, T1110, T1498 or T1190, or a short category when none fits>", "reasoning": "<at most two sentences>"}`;

export type JudgeInput = {
	trigger: ResponseTrigger;
	targetKind: ResponseGroup;
	/** Already redacted for the model: an address keeps its network part only. */
	target: string;
	observed: number;
	threshold: number;
	windowSeconds: number;
	summary: Record<string, number>;
	labels: Record<string, string>;
};

/** What the model sees of a client address: its /24 (IPv4) or /48 (IPv6) network, never the full address. */
// SHIELD: moved to mask.ts (pure, client-safe); re-exported here for existing callers.
export { maskTarget } from "@/lib/platform/response-rules/mask";

export function judgeBrief(input: JudgeInput): string {
	const lines = [
		`Trigger: ${input.trigger} (observed ${input.observed} against a threshold of ${input.threshold} in ${input.windowSeconds} seconds)`,
		`Target: ${input.targetKind} ${input.target}`,
		`Window counts: ${Object.entries(input.summary)
			.map(([k, v]) => `${k}=${v}`)
			.join(", ")}`,
	];
	// SHIELD: security — a label (a network owner's registered name, a client
	// kind) is the outside world's text: one line, no separators, short, so it
	// can neither add a line to the brief nor pass for another field.
	const labels = Object.entries(input.labels).map(([k, v]) => [briefLabel(k, 32), briefLabel(v, 64)] as const);
	if (labels.length) lines.push(`Labels: ${labels.map(([k, v]) => `${k}=${v}`).join(", ")}`);
	return lines.join("\n");
}

/** A label as the brief may carry it: letters, digits and a few separators, at most max characters. */
export function briefLabel(value: unknown, max: number): string {
	return String(value ?? "")
		.normalize("NFKC")
		.replace(/[^\p{L}\p{N} ._\-/()]/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
}

const TECHNIQUE = /^T\d{4}(\.\d{3})?$/;

/** The model's answer, checked; null when it is not the object asked for. */
export function parseVerdict(text: string): AiVerdict | null {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(text.slice(start, end + 1));
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const v = raw as Record<string, unknown>;
	if (typeof v.isAttack !== "boolean") return null;
	if (typeof v.confidence !== "number" || !Number.isFinite(v.confidence) || v.confidence < 0 || v.confidence > 1) return null;
	const category = typeof v.category === "string" ? v.category.trim().slice(0, 40) : "";
	const reasoning = typeof v.reasoning === "string" ? v.reasoning.trim().slice(0, 500) : "";
	return { isAttack: v.isAttack, confidence: Math.round(v.confidence * 1000) / 1000, category: TECHNIQUE.test(category) ? category : category.replace(/[^\w .\-/]/g, "") || "unknown", reasoning };
}

export type Judge = (input: JudgeInput, context: { organisationId: string; databaseConfigId: string; subjectId: string }) => Promise<StoredVerdict>;

/** The judge on the analyst's model. Never throws. */
export const liveJudge: Judge = async (input, context) => {
	try {
		const { runAnalystTask } = await import("@/lib/platform/analyst/service");
		const result = await runAnalystTask({
			organisationId: context.organisationId,
			databaseConfigId: context.databaseConfigId,
			feature: "analyst.response",
			subject: { type: "response_action", id: context.subjectId },
			prepare: async () => ({
				system: JUDGE_SYSTEM_PROMPT,
				brief: judgeBrief(input),
				inputSummary: { trigger: input.trigger, targetKind: input.targetKind, windowSeconds: input.windowSeconds },
				wrapUp: "Answer now with the JSON object only.",
			}),
			maxSteps: 1,
			maxOutputTokens: 300,
			timeoutMs: 20_000,
		});
		if (result.status === "refused") return { unavailable: result.reason };
		if (result.status === "failed") return { unavailable: result.errorCode };
		const verdict = parseVerdict(result.text);
		if (!verdict) return { unavailable: "unreadable" };
		return { ...verdict, model: result.model, runId: result.runId };
	} catch {
		return { unavailable: "error" };
	}
};

export const isVerdict = (v: StoredVerdict | null | undefined): v is AiVerdict & { model?: string } => !!v && !("unavailable" in v);
