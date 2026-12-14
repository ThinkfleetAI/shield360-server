import { OWNED_MARK } from "../model";
import { ProviderError, liveHttpDeps, providerRequest, sanitizeDetail, type HttpDeps } from "../http";
import { asCidr, freePriorities, ownedKey } from "../planner";
import { asProviderError } from "./cloudflare";
import type { ApplyResult, DesiredEntry, ExternalFirewallConnector, Plan, RemoteRule } from "./types";

// SHIELD: external firewalls — Google Cloud Armor security policy rules.
// UNVERIFIED until the owner provides a test project: written against the
// documented Compute API and tested with mocks only.
//
// Each entry is one rule with the description "shield360:<key> …" at the
// lowest free priority at or above the firewall's base (1000 unless set).
// An address on the whole site uses the basic SRC_IPS_V1 match; paths,
// countries and ASNs use the advanced (CEL) expression. Action deny(403). A
// challenge would need a reCAPTCHA Enterprise key on the policy, so it is
// reported "not supported". Least privilege: a custom role with
// compute.securityPolicies.get and compute.securityPolicies.update (what
// addRule and removeRule need) on the project
// (PR body), through a service account key.

export type GcpConfig = { projectId: string; policyName: string; priorityBase?: number };
export type GcpTokenProvider = (serviceAccountKey: string) => Promise<string>;

export const liveGcpToken: GcpTokenProvider = async (serviceAccountKey) => {
	const { JWT } = await import("google-auth-library");
	try {
		const key = JSON.parse(serviceAccountKey) as { client_email: string; private_key: string };
		const client = new JWT({ email: key.client_email, key: key.private_key, scopes: ["https://www.googleapis.com/auth/compute"] });
		const { token } = await client.getAccessToken();
		if (!token) throw new Error("no token");
		return token;
	} catch {
		throw new ProviderError("auth_failed", false, "google token");
	}
};

const DEFAULT_RULE_PRIORITY = 2147483647;

function classify(_status: number, body: unknown) {
	const err = (body as { error?: { status?: string; message?: string; errors?: { reason?: string }[] } } | null)?.error;
	if (!err) return null;
	const reason = err.errors?.[0]?.reason ?? err.status ?? "";
	const detail = sanitizeDetail(reason);
	if (/quota|limitExceeded|RESOURCE_EXHAUSTED/i.test(`${reason} ${err.message ?? ""}`)) return { code: "quota" as const, retryable: false, detail };
	if (/PERMISSION_DENIED|forbidden/i.test(reason)) return { code: "forbidden" as const, retryable: false, detail };
	if (/UNAUTHENTICATED|authError/i.test(reason)) return { code: "auth_failed" as const, retryable: false, detail };
	if (/resourceNotReady|resourceInUseByAnotherResource/i.test(reason)) return { code: "conflict" as const, retryable: false, detail };
	return null;
}

export function cloudArmorExpression(entry: Pick<DesiredEntry, "actor" | "paths">): string {
	const { kind, value } = entry.actor;
	let actor: string;
	if (kind === "ip") actor = `inIpRange(origin.ip, '${asCidr(value)}')`;
	else if (kind === "asn") actor = `origin.asn == ${Number(value)}`;
	else if (kind === "country") actor = `origin.region_code == '${value}'`;
	else throw new ProviderError("rejected", false, "actor not supported");
	if (!entry.paths.length) return actor;
	// Paths are validated (model.ts isPath): no quote can reach the CEL string.
	return `${actor} && (${entry.paths.map((p) => `request.path.startsWith('${p}')`).join(" || ")})`;
}

type ArmorRule = { priority: number; description?: string; action?: string; match?: unknown };

export class GcpCloudArmorConnector implements ExternalFirewallConnector {
	readonly provider = "gcp_cloud_armor" as const;

	constructor(
		private readonly firewallId: string,
		private readonly config: GcpConfig,
		private readonly serviceAccountKey: string,
		private readonly deps: HttpDeps = liveHttpDeps,
		private readonly token: GcpTokenProvider = liveGcpToken
	) {}

	private get base() {
		return `https://compute.googleapis.com/compute/v1/projects/${this.config.projectId}/global/securityPolicies/${this.config.policyName}`;
	}

	private async request(method: "GET" | "POST", url: string, body: unknown | undefined, idempotent: boolean) {
		const token = await this.token(this.serviceAccountKey);
		return providerRequest(
			{ limiterKey: `gcp:${this.config.projectId}`, url, method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body), idempotent, classify },
			this.deps
		);
	}

	private async policy(): Promise<{ rules?: ArmorRule[] }> {
		return ((await this.request("GET", this.base, undefined, true)).body ?? {}) as { rules?: ArmorRule[] };
	}

	async test(): Promise<void> {
		await this.policy();
	}

	async readRules(): Promise<RemoteRule[]> {
		const { rules = [] } = await this.policy();
		return rules.map((r) => {
			const key = ownedKey(r.description);
			return { ref: String(r.priority), name: (r.description || `priority ${r.priority}`).slice(0, 120), owned: !!key, key, action: String(r.action ?? ""), summary: JSON.stringify(r.match ?? {}).slice(0, 200), meta: { priority: r.priority } };
		});
	}

	async apply(plan: Plan): Promise<ApplyResult> {
		const result: ApplyResult = { added: {}, removed: [], failed: [] };
		for (const rule of plan.remove) {
			if (!rule.owned || !rule.key) continue;
			try {
				// Removal is by priority: read it again so a rule someone moved there is never taken.
				const current = (await this.policy()).rules?.find((r) => r.priority === Number(rule.meta?.priority));
				if (current && ownedKey(current.description) === rule.key) await this.request("POST", `${this.base}/removeRule?priority=${current.priority}`, undefined, true);
				result.removed.push(rule.ref);
			} catch (error) {
				result.failed.push({ key: rule.key, ref: rule.ref, error: asProviderError(error) });
			}
		}
		if (!plan.add.length) return result;
		let taken: number[];
		try {
			taken = ((await this.policy()).rules ?? []).map((r) => r.priority);
		} catch (error) {
			for (const e of plan.add) result.failed.push({ key: e.key, ref: null, error: asProviderError(error) });
			return result;
		}
		const priorities = freePriorities([...taken, DEFAULT_RULE_PRIORITY], this.config.priorityBase ?? 1000, plan.add.length, DEFAULT_RULE_PRIORITY - 1);
		for (const [i, entry] of plan.add.entries()) {
			const match =
				entry.actor.kind === "ip" && !entry.paths.length
					? { versionedExpr: "SRC_IPS_V1", config: { srcIpRanges: [asCidr(entry.actor.value)] } }
					: { expr: { expression: cloudArmorExpression(entry) } };
			try {
				await this.request("POST", `${this.base}/addRule`, { priority: priorities[i], description: `${OWNED_MARK}:${entry.key} ${entry.label}`.slice(0, 2048), action: "deny(403)", match }, false);
				result.added[entry.key] = String(priorities[i]);
			} catch (error) {
				result.failed.push({ key: entry.key, ref: null, error: asProviderError(error) });
			}
		}
		return result;
	}
}
