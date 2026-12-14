/*
 * Shield360 hosted multi-tenant proxy.
 * Licensed under the Elastic License 2.0; see tools/oss/licenses or LICENSING.md.
 * Copyright ThinkFleet. Source-available, not Apache-2.0.
 */
import getMessage from "@/constants/messages";
import { devicePolicyVersion } from "@/lib/platform/collector/device-policy";
import { hasHostedProxySecret, hostedProxySecret } from "@/lib/platform/collector/proxy-keys";
import { getCollectorPolicy, getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import type { ReportedEvent } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { approvedModelsEnforcement, getApprovedModelsPolicy, type ApprovedModelsEnforcement } from "@/lib/platform/governance/approved-models-policy";
import asaw from "@/utils/asaw";
// SHIELD: company AI accounts only — tenant restriction IDs for Anthropic requests.
import { companyAccountsFor } from "@/lib/platform/ai-accounts/enforcement";
import type { CustomDataKind } from "@/lib/platform/collector/custom-data-kinds";

// SHIELD: what the hosted AI proxy is handed and what it may report.
//
// The policy is the AI part of the device policy (GET
// /api/collector/device/policy): the same organisation settings a self-run
// proxy enforces, and nothing else — no collection levels, people or hosts.
// Its version is a hash of exactly these fields. SHIELD: central policy —
// aiGuard and aiGuardKinds here are the AI proxy channel's actions
// (proxyGuard / proxyGuardKinds of the effective enforcement policy), which
// equal the extension's unless the organisation set the proxy apart.
//
// Events are guard decisions only, rebuilt from an allowlist: the proxy (or
// anything holding the service secret) cannot set a tenant, a collector, a
// host, another source, or any attribute a guard decision does not have.

export type HostedProxyPolicy = {
	aiGuard: string;
	aiGuardKinds: Record<string, string>;
	aiTools: Record<string, string>;
	guardFailClosed: boolean;
	/** SHIELD: the approved list, when the policy warns or blocks outside it. */
	approvedModels?: ApprovedModelsEnforcement;
	/**
	 * SHIELD: company AI accounts only — present only when the policy blocks
	 * personal and other organisations' accounts and the company's IDs could
	 * be read: the proxy then sets the vendor's tenant restriction header.
	 */
	personalAiAccounts?: "block";
	companyAccounts?: { tenantRestriction: { anthropicOrgIds: string[]; chatgptWorkspaceIds: string[] } };
	/**
	 * SHIELD: custom data kinds — the organisation's own kinds with the AI
	 * proxy's action for each. Present only when there are some, so a policy
	 * without them keeps the version it had.
	 */
	customDataKinds?: Array<CustomDataKind & { actions: { proxy: string } }>;
	guardFingerprintKey?: string;
	version: string;
};

/** The AI policy the hosted proxy enforces for one environment. */
export async function hostedProxyPolicy(databaseConfigId: string): Promise<HostedProxyPolicy> {
	const policy = await getCollectorPolicy(databaseConfigId);
	// As for devices: a list that cannot be read is left out, not guessed.
	const [, approvedList] = await asaw(Promise.resolve().then(() => getApprovedModelsPolicy(databaseConfigId)));
	const [, accounts] = await asaw(companyAccountsFor(databaseConfigId, policy.personalAiAccounts === "block" ? "block" : undefined));
	const view = {
		aiGuard: policy.proxyGuard ?? policy.aiGuard,
		aiGuardKinds: policy.proxyGuardKinds ?? policy.aiGuardKinds ?? {},
		aiTools: policy.aiTools || {},
		guardFailClosed: policy.guardFailClosed === true,
		approvedModels: approvedList ? approvedModelsEnforcement(approvedList, policy.approvedModelsMode) : undefined,
		...(accounts?.tenantRestriction ? { personalAiAccounts: "block" as const, companyAccounts: { tenantRestriction: accounts.tenantRestriction } } : {}),
		...(policy.customDataKinds?.length
			? { customDataKinds: policy.customDataKinds.map(({ id, name, match, actions }) => ({ id, name, match, actions: { proxy: actions.proxy } })) }
			: {}),
	};
	// As for devices: a fingerprint key that cannot be read or made costs
	// fingerprints, not the policy.
	const [, guardFingerprintKey] = await asaw(Promise.resolve().then(() => getGuardFingerprintKey(databaseConfigId)));
	return {
		...view,
		guardFingerprintKey: guardFingerprintKey || undefined,
		version: devicePolicyVersion({ ...view, scope: "hosted-proxy" }),
	};
}

/** The host every hosted decision is recorded against. */
export const HOSTED_PROXY_HOST = "hosted-proxy";
/** The upstreams the hosted proxy serves; its client is `<upstream>-api`. */
export const HOSTED_PROXY_CLIENTS = ["openai-api", "anthropic-api", "gemini-api"] as const;
const FALLBACK_CLIENT = "proxy-api";

const ACTIONS = new Set(["warned", "redacted", "blocked"]);
// SHIELD: agent-authorization — the proxy's refusals and fail-open warnings for an agent's call.
const GUARD_NAMES = new Set(["prompt-protection", "ai-tools", "approved-models", "agent-authorization"]);
const MAX_USER_LENGTH = 256;

// Attributes copied as they came (the ingest path bounds their length).
const COPIED = [
	"shield360.guard.event_id",
	"shield360.guard.kinds",
	"shield360.guard.findings",
	"shield360.guard.fingerprints",
	"shield360.guard.policy_version",
	"gen_ai.request.model",
] as const;
const NUMERIC = ["gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens"] as const;

/** A user name fit to keep: printable ASCII, bounded; anything else is dropped. */
export function cleanHostedUser(value: unknown): string {
	if (typeof value !== "string") return "";
	const v = value.trim();
	if (!v || v.length > MAX_USER_LENGTH || !/^[\x20-\x7e]+$/.test(v)) return "";
	return v;
}

function text(value: unknown): string {
	return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

/**
 * The guard decisions among what the hosted proxy sent, each rebuilt from the
 * allowlist with its source forced to "proxy", its target to "prompt" and its
 * client to one of the hosted upstreams. Anything else is dropped.
 */
export function sanitizeHostedEvents(events: unknown[]): ReportedEvent[] {
	const out: ReportedEvent[] = [];
	for (const event of events) {
		if (!event || typeof event !== "object" || Array.isArray(event)) continue;
		const e = event as { name?: unknown; time?: unknown; attrs?: unknown };
		if (e.name !== COLLECTOR_EVENTS.guardDecision) continue;
		const attrs = e.attrs && typeof e.attrs === "object" && !Array.isArray(e.attrs) ? (e.attrs as Record<string, unknown>) : {};
		const action = text(attrs["shield360.guard.action"]);
		if (!ACTIONS.has(action)) continue;
		const clean: Record<string, unknown> = {
			"shield360.guard.source": "proxy",
			"shield360.guard.target": "prompt",
			"shield360.guard.action": action,
			"shield360.guard.client": (HOSTED_PROXY_CLIENTS as readonly string[]).includes(text(attrs["shield360.guard.client"]))
				? text(attrs["shield360.guard.client"])
				: FALLBACK_CLIENT,
			"shield360.guard.name": GUARD_NAMES.has(text(attrs["shield360.guard.name"])) ? text(attrs["shield360.guard.name"]) : "prompt-protection",
			"user.name": cleanHostedUser(attrs["user.name"]),
			"host.name": HOSTED_PROXY_HOST,
		};
		for (const key of COPIED) {
			const value = text(attrs[key]);
			if (value) clean[key] = value;
		}
		for (const key of NUMERIC) {
			const n = Number(attrs[key]);
			if (Number.isFinite(n) && n > 0) clean[key] = Math.floor(n);
		}
		if (attrs["shield360.guard.policy_unavailable"] === true) clean["shield360.guard.policy_unavailable"] = true;
		out.push({ name: COLLECTOR_EVENTS.guardDecision, time: typeof e.time === "string" ? e.time : undefined, attrs: clean });
	}
	return out;
}

/**
 * The internal routes' gate. Without a configured service secret the routes
 * do not exist (404), so a self-hosted deployment has no such surface; with
 * one, a request must carry it (401). A session cookie is never read.
 * Returns the secret when the request may proceed.
 */
export function authenticateHostedProxy(request: Request): [Response, null] | [null, string] {
	const m = getMessage();
	const secret = hostedProxySecret();
	if (!secret) return [Response.json({ err: m.HOSTED_PROXY_NOT_FOUND }, { status: 404 }), null];
	if (!hasHostedProxySecret(request, secret)) {
		return [Response.json({ err: m.HOSTED_PROXY_SECRET_REJECTED }, { status: 401 }), null];
	}
	return [null, secret];
}

/** Reads a JSON body within a size limit: the value, or "too-large" / "malformed". */
export async function readBoundedJson(request: Request, maxBytes: number): Promise<{ ok: true; value: unknown } | { ok: false; reason: "too-large" | "malformed" }> {
	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > maxBytes) return { ok: false, reason: "too-large" };
	try {
		const text = await request.text();
		if (text.length > maxBytes) return { ok: false, reason: "too-large" };
		return { ok: true, value: JSON.parse(text) };
	} catch {
		return { ok: false, reason: "malformed" };
	}
}
