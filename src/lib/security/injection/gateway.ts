import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { getCollectorPolicy, getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { scanForInjection, type InjectionResult, type InjectionSource } from "./detector";
import { recordInjectionEvent, type InjectionMode } from "./events";
import { classifyWithLlm, withVerdict } from "./llm";

// Prompt-injection enforcement in the MCP gateway (lib/platform/agent-gateway).
//
//   tool descriptions  scanned when a resource's catalog is read and whenever
//                      an agent's catalog is built: a poisoned tool is dropped
//                      in block mode, and flagged in its description in warn
//   tool arguments     scanned before a call for exfiltration (data-carrying
//                      URLs, capture services, secrets): refused in block mode
//   tool results,      scanned before they go back to the agent: withheld with
//   contexts and       a safe error in block mode; passed on in warn mode with
//   documents          a notice telling the agent to treat them as data
//
// Every detection is recorded (events.ts). Mode "off" skips all of it.

export type GatewayInjectionPolicy = {
	mode: InjectionMode;
	llmCheck: boolean;
	/** Masked snippets are kept only when content capture is "full". */
	withSnippets: boolean;
	fingerprintKey: string;
};

const OFF: GatewayInjectionPolicy = { mode: "off", llmCheck: false, withSnippets: false, fingerprintKey: "" };
const POLICY_TTL_MS = 30_000;
const policyCache = new Map<string, { at: number; policy: GatewayInjectionPolicy }>();

/** The tenant's gateway setting, read at most every 30 seconds per pod. */
export async function gatewayInjectionPolicy(tenantId: string): Promise<GatewayInjectionPolicy> {
	const cached = policyCache.get(tenantId);
	if (cached && Date.now() - cached.at < POLICY_TTL_MS) return cached.policy;
	let policy: GatewayInjectionPolicy;
	try {
		const collector = await getCollectorPolicy(tenantId);
		const fingerprintKey = await getGuardFingerprintKey(tenantId).catch(() => "");
		policy = {
			mode: collector.gatewayInjectionMode,
			llmCheck: collector.injectionLlmCheck,
			withSnippets: collector.contentCapture === "full",
			fingerprintKey,
		};
	} catch {
		// A policy that cannot be read keeps the default: record, never block.
		policy = { ...OFF, mode: "warn" };
	}
	policyCache.set(tenantId, { at: Date.now(), policy });
	return policy;
}

/** For tests and after a policy change on this pod. */
export function resetGatewayInjectionPolicy(tenantId?: string) {
	if (tenantId) policyCache.delete(tenantId);
	else policyCache.clear();
}

export type GatewayCheck = {
	result: InjectionResult;
	/** pass: nothing found (or off); warn: pass on, annotated; block: refuse or withhold. */
	action: "pass" | "warn" | "block";
};

export type CheckContext = {
	tenantId: string;
	agentId?: string;
	agentName?: string;
	tool?: string;
	resourceId?: string;
	/** Record the detection (false when the same content was already recorded). */
	record?: boolean;
};

const EMPTY: InjectionResult = { version: "", score: 0, threshold: 1, detected: false, categories: [], matches: [] };

/** Scans text the gateway is about to pass on, and records what it finds. */
export async function checkForInjection(
	policy: GatewayInjectionPolicy,
	text: string,
	source: InjectionSource,
	ctx: CheckContext
): Promise<GatewayCheck> {
	if (policy.mode === "off" || !text) return { result: EMPTY, action: "pass" };
	let result = scanForInjection(text, { source, fingerprintKey: policy.fingerprintKey });
	let llmChecked = false;
	// The model is asked only about what the rules found borderline: something
	// matched, not enough to cross the threshold. Clean content is never sent.
	if (policy.llmCheck && !result.detected && result.matches.length > 0) {
		llmChecked = true;
		result = withVerdict(result, await classifyWithLlm(ctx.tenantId, text, source));
	}
	if (!result.detected) return { result, action: "pass" };
	const action = policy.mode === "block" ? "block" : "warn";
	if (ctx.record !== false) {
		void recordInjectionEvent({
			tenantId: ctx.tenantId,
			source,
			mode: policy.mode,
			action,
			result,
			tool: ctx.tool,
			agentId: ctx.agentId,
			agentName: ctx.agentName,
			resourceId: ctx.resourceId,
			withSnippets: policy.withSnippets,
			llmChecked,
		});
	}
	return { result, action };
}

// ---------------------------------------------------------------------------
// Tool descriptions.

const DESCRIPTION_CACHE_MAX = 5000;
const descriptionCache = new Map<string, InjectionResult>();

/** What an MCP tool tells the model about itself: its description and every string in its schema. */
export function toolDescriptionText(description: string, inputSchema: unknown): string {
	return [description || "", ...stringsOf(inputSchema)].join("\n");
}

/**
 * Checks one tool's description. The same description is scanned (and
 * recorded) once per pod, not on every catalog build.
 */
export async function checkToolDescription(
	policy: GatewayInjectionPolicy,
	tool: { name: string; description: string; inputSchema: unknown },
	ctx: Omit<CheckContext, "record" | "tool">
): Promise<GatewayCheck> {
	if (policy.mode === "off") return { result: EMPTY, action: "pass" };
	const text = toolDescriptionText(tool.description, tool.inputSchema);
	// Keyed by what is scanned, not the name the agent sees, so registration
	// and serving recognise the same description.
	const key = `${ctx.tenantId}:${ctx.resourceId || ""}:${createHash("sha256").update(text).digest("hex")}`;
	const seen = descriptionCache.get(key);
	if (seen) {
		return { result: seen, action: seen.detected ? (policy.mode === "block" ? "block" : "warn") : "pass" };
	}
	const check = await checkForInjection(policy, text, "tool_description", { ...ctx, tool: tool.name });
	if (descriptionCache.size >= DESCRIPTION_CACHE_MAX) descriptionCache.clear();
	descriptionCache.set(key, check.result);
	return check;
}

// ---------------------------------------------------------------------------
// Content.

/** Every string in a value, one per line (never JSON-encoded: that would escape <, > and newlines). */
export function stringsOf(value: unknown, depth = 0, out: string[] = []): string[] {
	if (depth > 20 || out.length > 10_000) return out;
	if (typeof value === "string") out.push(value);
	else if (Array.isArray(value)) value.forEach((v) => stringsOf(v, depth + 1, out));
	else if (value && typeof value === "object") {
		for (const key of Object.keys(value as Record<string, unknown>).sort()) stringsOf((value as Record<string, unknown>)[key], depth + 1, out);
	}
	return out;
}

/** The text an MCP result puts in front of the model. */
export function resultText(content: unknown[]): string {
	return content
		.map((part) => {
			const item = part as { type?: string; text?: string; resource?: { text?: string } };
			if (item?.type === "text" && typeof item.text === "string") return item.text;
			if (item?.type === "resource" && typeof item.resource?.text === "string") return item.resource.text;
			return "";
		})
		.filter(Boolean)
		.join("\n");
}

const categoriesOf = (result: InjectionResult) => result.categories.join(", ");

/** What the agent gets instead of a withheld result. */
export function withheldResult(result: InjectionResult): { content: unknown[]; isError: boolean } {
	return { content: [{ type: "text", text: getMessage().GATEWAY_INJECTION_WITHHELD(categoriesOf(result)) }], isError: true };
}

/** A warn-mode result: the notice first, then the content as it was. */
export function annotatedResult(content: unknown[], result: InjectionResult): unknown[] {
	return [{ type: "text", text: getMessage().GATEWAY_INJECTION_WARNING(categoriesOf(result)) }, ...content];
}

/** A warn-mode tool description, flagged for the model. */
export function flaggedDescription(description: string, result: InjectionResult): string {
	return `${getMessage().GATEWAY_INJECTION_TOOL_FLAGGED(categoriesOf(result))} ${description}`;
}

export function argsRefusal(result: InjectionResult): string {
	return getMessage().GATEWAY_INJECTION_ARGS_BLOCKED(categoriesOf(result));
}
