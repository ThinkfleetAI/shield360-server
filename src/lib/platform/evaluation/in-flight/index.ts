import { setInFlightContentTap, type InFlightContent, type InFlightSpan } from "@/lib/platform/retention/in-flight";
import { SUPPORTED_EVALUATION_OPERATIONS } from "@/constants/traces";
import { InFlightBuffer, type InFlightJob, type JobResult } from "@/lib/platform/evaluation/in-flight/buffer";
import { CoverageRecorder } from "@/lib/platform/evaluation/in-flight/coverage";
import { InFlightBudget } from "@/lib/platform/evaluation/in-flight/budget";
import { type InFlightCaps, resolveInFlightCaps } from "@/lib/platform/evaluation/in-flight/caps";
import { OPERATION_ATTRIBUTE, selectSpans, type InFlightCandidate } from "@/lib/platform/evaluation/in-flight/select";
import { indexInputs, scrubEvaluations } from "@/lib/platform/evaluation/in-flight/scrub";
import { resolveEvalSampleRate } from "@/lib/platform/evaluation/sampling";
import { PROMPT_ATTRIBUTE_KEYS, RESPONSE_ATTRIBUTE_KEYS } from "@/lib/platform/evaluation/prompt-completion";
import type { EvaluationConfigWithSecret } from "@/types/evaluation";
import type { TraceRow } from "@/types/trace";
import { jsonParse } from "@/utils/json";

// SHIELD: in-flight evaluation.
//
// When an organisation does not store prompts and responses, evaluations
// cannot read them back later, so they run as the content arrives:
//
//   ingest ─▶ retention tap ─▶ select (operation, sample) ─▶ buffer (memory,
//   ≤ 10 min) ─▶ judge ─▶ scores, labels and cleaned explanations stored by
//   span id ─▶ content let go
//
// Only environments with automatic evaluation on take part, and only while
// their content is not stored: with storage on, the scheduled evaluation
// reads stored spans as it always has (index.ts autoEvaluate), so nothing is
// judged twice. What became of each selected span is recorded (coverage.ts).

export const IN_FLIGHT_MAX_AGE_MS = 10 * 60_000;
const SETTINGS_TTL_MS = 60_000;

export type TenantInFlightSettings = { config: EvaluationConfigWithSecret; sampleRate: number; caps: InFlightCaps };

export type InFlightDeps = {
	loadSettings: (tenantId: string) => Promise<TenantInFlightSettings | null>;
	evaluate: typeof import("@/lib/platform/evaluation").evaluateTraceRow;
};

type Runtime = {
	buffer: InFlightBuffer;
	recorder: CoverageRecorder;
	budget: InFlightBudget;
	settings: Map<string, { at: number; value: Promise<TenantInFlightSettings | null> }>;
	deps: InFlightDeps;
	tap?: (content: InFlightContent) => Promise<void>;
};

const RUNTIME_KEY = Symbol.for("shield360.evaluation.inFlight");
type Holder = { [RUNTIME_KEY]?: Runtime };
const holder = globalThis as unknown as Holder;

async function loadSettingsFromDb(tenantId: string): Promise<TenantInFlightSettings | null> {
	const { getEvaluationConfigByDbConfigId } = await import("@/lib/platform/evaluation/config");
	let config: EvaluationConfigWithSecret;
	try {
		config = await getEvaluationConfigByDbConfigId(tenantId, false);
	} catch {
		return null; // No configuration, or no key to call the judge with.
	}
	if (!config?.id || !config.auto || !config.secret?.value) return null;
	const meta = jsonParse(config.meta || "{}") as Record<string, unknown>;
	return { config, sampleRate: resolveEvalSampleRate(meta?.evalSampleRate), caps: resolveInFlightCaps(meta || {}) };
}

const defaultDeps: InFlightDeps = {
	loadSettings: loadSettingsFromDb,
	evaluate: async (...args) => (await import("@/lib/platform/evaluation")).evaluateTraceRow(...args),
};

/** The process's one runtime; created on first use. */
export function inFlightRuntime(deps: Partial<InFlightDeps> = {}): Runtime {
	const existing = holder[RUNTIME_KEY];
	if (existing) return existing;
	const settings: Runtime["settings"] = new Map();
	const recorder = new CoverageRecorder();
	const budget = new InFlightBudget();
	const runtime = {} as Runtime;
	runtime.settings = settings;
	runtime.recorder = recorder;
	runtime.budget = budget;
	runtime.deps = { ...defaultDeps, ...deps };
	runtime.buffer = new InFlightBuffer({
		maxQueued: 500,
		maxQueuedPerTenant: 100,
		workers: 4,
		perTenantConcurrency: 2,
		maxAgeMs: IN_FLIGHT_MAX_AGE_MS,
		perMinute: (tenantId) => cachedCaps(runtime, tenantId)?.perMinute ?? 0,
		run: (job) => runJob(runtime, job),
		record: (tenantId, ref, outcome, reason) => recorder.record(tenantId, ref, outcome, reason),
	});
	holder[RUNTIME_KEY] = runtime;
	return runtime;
}

/** Forget the runtime (tests). Waiting content is let go. */
export function resetInFlightRuntime(): void {
	const runtime = holder[RUNTIME_KEY];
	runtime?.buffer.expireAll("shutdown");
	delete holder[RUNTIME_KEY];
}

const resolved = new WeakMap<Promise<TenantInFlightSettings | null>, TenantInFlightSettings | null>();

function settingsFor(runtime: Runtime, tenantId: string): Promise<TenantInFlightSettings | null> {
	const now = Date.now();
	const hit = runtime.settings.get(tenantId);
	if (hit && now - hit.at < SETTINGS_TTL_MS) return hit.value;
	const value = runtime.deps.loadSettings(tenantId).catch(() => null);
	value.then((v) => resolved.set(value, v));
	runtime.settings.set(tenantId, { at: now, value });
	return value;
}

function cachedCaps(runtime: Runtime, tenantId: string): InFlightCaps | undefined {
	const hit = runtime.settings.get(tenantId);
	return hit ? resolved.get(hit.value)?.caps : undefined;
}

const supported = (span: InFlightSpan) => (SUPPORTED_EVALUATION_OPERATIONS as readonly string[]).includes(span.attributes[OPERATION_ATTRIBUTE] || "");

/** The tap: picks the spans an evaluation applies to and buffers them. */
export async function handleInFlightContent(content: InFlightContent, runtime: Runtime = inFlightRuntime()): Promise<void> {
	// With content stored, the scheduled evaluation reads it back.
	if (content.signal !== "traces" || content.settings.storeContent) return;
	const spans = (content.spans || []).filter(supported);
	if (!spans.length) return;
	const settings = await settingsFor(runtime, content.tenantId);
	if (!settings) return;
	const { evaluate, skipped } = selectSpans(spans, settings.sampleRate);
	for (const ref of skipped) runtime.recorder.record(content.tenantId, ref, "skipped", "sample");
	for (const candidate of evaluate) runtime.buffer.offer(content.tenantId, candidate);
}

/** The span as the trace evaluation reads it, content included, in memory only. */
export function traceRowOf(c: InFlightCandidate): TraceRow {
	const spanAttributes: Record<string, string> = { ...c.attributes };
	if (c.prompt) spanAttributes[PROMPT_ATTRIBUTE_KEYS[0]] = c.prompt;
	if (c.response) spanAttributes[RESPONSE_ATTRIBUTE_KEYS[0]] = c.response;
	return {
		TraceId: c.traceId,
		SpanId: c.spanId,
		SpanName: c.name,
		SpanKind: c.kind,
		StatusCode: c.statusCode,
		ServiceName: c.serviceName,
		Timestamp: c.startTime,
		ResourceAttributes: c.resourceAttributes,
		SpanAttributes: spanAttributes,
	} as unknown as TraceRow;
}

async function runJob(runtime: Runtime, job: InFlightJob & { candidate: InFlightCandidate }): Promise<JobResult> {
	const settings = await settingsFor(runtime, job.tenantId);
	if (!settings) return { outcome: "failed", reason: "not_configured" };
	const allowance = await runtime.budget.allowance(job.tenantId, settings.caps);
	if (!allowance.ok) return { outcome: "capped", reason: allowance.reason };
	const c = job.candidate;
	const index = indexInputs([c.prompt, c.response]);
	const result = await runtime.deps.evaluate(traceRowOf(c), settings.config, job.tenantId, {
		forbidQuotes: true,
		sanitise: (results) => scrubEvaluations(results, index),
		extraMeta: { traceId: c.traceId, contentStored: "no" },
	});
	if (result.success || result.stage === "store") runtime.budget.note(job.tenantId, result.cost || 0);
	if (result.success) return { outcome: "evaluated", reason: "judged" };
	return { outcome: "failed", reason: result.stage === "store" ? "store_error" : "judge_error" };
}

/**
 * Registers the tap, idempotently. Called where ingest lives (register.ts,
 * imported by the OTLP ingest modules), so it does not depend on start-up
 * code sharing this process's globals with the route handlers.
 * SHIELD360_INFLIGHT_EVALUATIONS=false turns it off.
 *
 * Deliberately no SIGTERM handler: listening for it would change how the
 * process shuts down. Content waiting when a pod stops is lost uncounted;
 * everything else that is not evaluated in time is counted as expired.
 */
export function registerInFlightEvaluations(): boolean {
	if (process.env.SHIELD360_INFLIGHT_EVALUATIONS === "false") return false;
	const runtime = inFlightRuntime();
	if (runtime.tap) {
		setInFlightContentTap(runtime.tap);
		return true;
	}
	runtime.tap = (content) => handleInFlightContent(content, runtime);
	setInFlightContentTap(runtime.tap);
	return true;
}
