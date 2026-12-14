import { OWNED_MARK } from "../model";
import { ProviderError, liveHttpDeps, providerRequest, sanitizeDetail, type HttpDeps } from "../http";
import { asCidr, freePriorities, ownedKey } from "../planner";
import { asProviderError } from "./cloudflare";
import type { ApplyResult, DesiredEntry, ExternalFirewallConnector, Plan, RemoteRule } from "./types";

// SHIELD: external firewalls — Azure, through Azure Resource Manager with a
// service principal (client credentials). UNVERIFIED until the owner
// provides a test subscription: written against the documented ARM API and
// tested with mocks only.
//
//   Front Door WAF policy        custom rules "shield360<key>" (letters and
//                                digits only), block; paths as a regex on
//                                RequestUri (Front Door may give the full URL)
//   Application Gateway WAF      custom rules "shield360<key>", block; paths as
//   policy                       BeginsWith on RequestUri (path and query)
//   Network security group       inbound Deny rules "shield360-<key>" on the
//                                source address; no paths (below HTTP)
//
// WAF policies are read and written whole (PUT), under the policy's ETag, so
// a change someone made in between is never overwritten: a precondition
// failure re-reads and tries again. Least privilege: a custom role with only
// the read and write actions on the one policy or NSG (PR body).

type Kind = "azure_front_door_waf" | "azure_app_gateway_waf" | "azure_nsg";
export type AzureConfig = { tenantId: string; clientId: string; subscriptionId: string; resourceGroup: string; resourceName: string; priorityBase?: number };
export type AzureTokenProvider = (config: AzureConfig, secret: string) => Promise<string>;

export const liveAzureToken: AzureTokenProvider = async (config, secret) => {
	const { ClientSecretCredential } = await import("@azure/identity");
	try {
		const credential = new ClientSecretCredential(config.tenantId, config.clientId, secret);
		const token = await credential.getToken("https://management.azure.com/.default");
		if (!token?.token) throw new Error("no token");
		return token.token;
	} catch (error) {
		const name = (error as { name?: string })?.name || "";
		throw new ProviderError(/AuthenticationRequired|CredentialUnavailable|AuthenticationError/.test(name) ? "auth_failed" : "unavailable", false, sanitizeDetail(`entra ${name || "error"}`));
	}
};

const ARM = "https://management.azure.com";
const API_VERSION: Record<Kind, string> = {
	azure_front_door_waf: "2024-02-01",
	azure_app_gateway_waf: "2024-05-01",
	azure_nsg: "2024-05-01",
};
const RESOURCE: Record<Kind, string> = {
	azure_front_door_waf: "Microsoft.Network/FrontDoorWebApplicationFirewallPolicies",
	azure_app_gateway_waf: "Microsoft.Network/ApplicationGatewayWebApplicationFirewallPolicies",
	azure_nsg: "Microsoft.Network/networkSecurityGroups",
};
/** Custom rule priorities: Application Gateway allows 1–100; NSG rules 100–4096. */
const PRIORITY_RANGE: Record<Kind, [number, number]> = {
	azure_front_door_waf: [1, 1000],
	azure_app_gateway_waf: [1, 100],
	azure_nsg: [100, 4096],
};
const MAX_ETAG_RETRIES = 3;

function classify(_status: number, body: unknown) {
	const code = String((body as { error?: { code?: string } } | null)?.error?.code ?? "");
	const detail = sanitizeDetail(code);
	if (!code) return null;
	if (/AuthorizationFailed|LinkedAuthorizationFailed|Forbidden/.test(code)) return { code: "forbidden" as const, retryable: false, detail };
	if (/InvalidAuthenticationToken|ExpiredAuthenticationToken|AuthenticationFailed/.test(code)) return { code: "auth_failed" as const, retryable: false, detail };
	if (/NotFound/.test(code)) return { code: "not_found" as const, retryable: false, detail };
	if (/PreconditionFailed|Conflict|AnotherOperationInProgress/.test(code)) return { code: "conflict" as const, retryable: false, detail };
	if (/QuotaExceeded|LimitExceeded|MaxCustomRules|TooMany/.test(code)) return { code: "quota" as const, retryable: false, detail };
	if (/Throttl|TooManyRequests/.test(code)) return { code: "rate_limited" as const, retryable: true, detail };
	return null;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wafRuleName = (key: string) => `${OWNED_MARK}${key}`;
const nsgRuleName = (key: string) => `${OWNED_MARK}-${key}`;

type Policy = { etag?: string; location?: string; sku?: unknown; tags?: unknown; properties?: Record<string, unknown>; [k: string]: unknown };
type FdRule = { name: string; priority: number; action?: string; matchConditions?: unknown[]; [k: string]: unknown };

export class AzureConnector implements ExternalFirewallConnector {
	constructor(
		readonly provider: Kind,
		private readonly firewallId: string,
		private readonly config: AzureConfig,
		private readonly secret: string,
		private readonly deps: HttpDeps = liveHttpDeps,
		private readonly token: AzureTokenProvider = liveAzureToken
	) {}

	private get resourceUrl() {
		const c = this.config;
		return `${ARM}/subscriptions/${c.subscriptionId}/resourceGroups/${encodeURIComponent(c.resourceGroup)}/providers/${RESOURCE[this.provider]}/${encodeURIComponent(c.resourceName)}`;
	}

	private async request(method: "GET" | "PUT" | "DELETE", url: string, body?: unknown, headers: Record<string, string> = {}, accept?: number[]) {
		const token = await this.token(this.config, this.secret);
		const sep = url.includes("?") ? "&" : "?";
		return providerRequest(
			{
				limiterKey: `azure:${this.config.subscriptionId}`,
				url: `${url}${sep}api-version=${API_VERSION[this.provider]}`,
				method,
				headers: { authorization: `Bearer ${token}`, ...headers },
				body: body === undefined ? undefined : JSON.stringify(body),
				// A PUT carries the whole resource (or rule) under its ETag: repeating it is harmless.
				idempotent: true,
				accept,
				classify,
			},
			this.deps
		);
	}

	private async readResource(): Promise<Policy> {
		return ((await this.request("GET", this.resourceUrl)).body ?? {}) as Policy;
	}

	async test(): Promise<void> {
		await this.readResource();
	}

	private wafRules(policy: Policy): FdRule[] {
		const props = policy.properties ?? {};
		if (this.provider === "azure_front_door_waf") return (((props.customRules as { rules?: FdRule[] }) ?? {}).rules ?? []) as FdRule[];
		return ((props.customRules as FdRule[]) ?? []) as FdRule[];
	}

	async readRules(): Promise<RemoteRule[]> {
		const resource = await this.readResource();
		if (this.provider === "azure_nsg") {
			const rules = ((resource.properties?.securityRules as { name: string; properties?: Record<string, unknown> }[]) ?? []);
			return rules.map((r) => {
				const key = ownedKey(r.name);
				const p = r.properties ?? {};
				return { ref: r.name, name: r.name, owned: !!key, key, action: String(p.access ?? ""), summary: `${p.direction ?? ""} ${p.protocol ?? ""} from ${p.sourceAddressPrefix ?? (p.sourceAddressPrefixes as string[] | undefined)?.join(" ") ?? ""}`.trim(), meta: { priority: Number(p.priority ?? 0) } };
			});
		}
		return this.wafRules(resource).map((r) => {
			const key = ownedKey(r.name);
			return { ref: r.name, name: r.name, owned: !!key, key, action: String(r.action ?? ""), summary: `${(r.matchConditions ?? []).length} condition(s)`, meta: { priority: r.priority } };
		});
	}

	private actorCondition(entry: DesiredEntry) {
		const operator = entry.actor.kind === "country" ? "GeoMatch" : "IPMatch";
		const values = [entry.actor.kind === "ip" ? asCidr(entry.actor.value) : entry.actor.value];
		if (this.provider === "azure_front_door_waf") return { matchVariable: "RemoteAddr", operator, negateCondition: false, matchValue: values, transforms: [] };
		// The ARM schema spells it "negationConditon".
		return { matchVariables: [{ variableName: "RemoteAddr" }], operator, negationConditon: false, matchValues: values, transforms: [] };
	}

	private pathCondition(entry: DesiredEntry) {
		if (this.provider === "azure_front_door_waf") {
			const pattern = `^(https?://[^/]+)?(${entry.paths.map(escapeRegex).join("|")})`;
			return { matchVariable: "RequestUri", operator: "RegEx", negateCondition: false, matchValue: [pattern], transforms: [] };
		}
		return { matchVariables: [{ variableName: "RequestUri" }], operator: "BeginsWith", negationConditon: false, matchValues: entry.paths, transforms: [] };
	}

	private wafRule(entry: DesiredEntry, priority: number): FdRule {
		const conditions = [this.actorCondition(entry), ...(entry.paths.length ? [this.pathCondition(entry)] : [])];
		if (this.provider === "azure_front_door_waf") return { name: wafRuleName(entry.key), priority, enabledState: "Enabled", ruleType: "MatchRule", action: "Block", matchConditions: conditions };
		return { name: wafRuleName(entry.key), priority, state: "Enabled", ruleType: "MatchRule", action: "Block", matchConditions: conditions };
	}

	async apply(plan: Plan): Promise<ApplyResult> {
		if (this.provider === "azure_nsg") return this.applyNsg(plan);
		const result: ApplyResult = { added: {}, removed: [], failed: [] };
		const removing = plan.remove.filter((r) => r.owned && r.key);
		if (!plan.add.length && !removing.length) return result;
		let lastError: ProviderError | null = null;
		for (let attempt = 0; attempt < MAX_ETAG_RETRIES; attempt++) {
			try {
				const policy = await this.readResource();
				const drop = new Set(removing.map((r) => r.ref));
				const kept = this.wafRules(policy).filter((r) => !(drop.has(r.name) && ownedKey(r.name)));
				const present = new Set(kept.map((r) => r.name));
				const fresh = plan.add.filter((e) => !present.has(wafRuleName(e.key)));
				const [lo, hi] = PRIORITY_RANGE[this.provider];
				const priorities = freePriorities(kept.map((r) => r.priority), Math.max(this.config.priorityBase ?? 10, lo), fresh.length, hi);
				if (priorities.length < fresh.length) throw new ProviderError("quota", false, "no free custom rule priority");
				const rules = [...kept, ...fresh.map((e, i) => this.wafRule(e, priorities[i]))];
				const properties = { ...(policy.properties ?? {}) };
				if (this.provider === "azure_front_door_waf") properties.customRules = { ...((properties.customRules as object) ?? {}), rules };
				else properties.customRules = rules;
				// Read-only properties are dropped by ARM on PUT; the policy goes back as it came, plus our rules.
				const { etag, ...rest } = policy;
				await this.request("PUT", this.resourceUrl, { ...rest, properties }, etag ? { "if-match": etag } : {});
				for (const e of plan.add) result.added[e.key] = wafRuleName(e.key);
				for (const r of removing) result.removed.push(r.ref);
				lastError = null;
				break;
			} catch (error) {
				lastError = asProviderError(error);
				if (lastError.code !== "conflict") break;
			}
		}
		if (lastError) {
			for (const e of plan.add) result.failed.push({ key: e.key, ref: null, error: lastError });
			for (const r of removing) result.failed.push({ key: r.key, ref: r.ref, error: lastError });
		}
		return result;
	}

	private async applyNsg(plan: Plan): Promise<ApplyResult> {
		const result: ApplyResult = { added: {}, removed: [], failed: [] };
		for (const rule of plan.remove) {
			if (!rule.owned || !ownedKey(rule.ref)) continue;
			try {
				await this.request("DELETE", `${this.resourceUrl}/securityRules/${encodeURIComponent(rule.ref)}`, undefined, {}, [404]);
				result.removed.push(rule.ref);
			} catch (error) {
				result.failed.push({ key: rule.key, ref: rule.ref, error: asProviderError(error) });
			}
		}
		if (!plan.add.length) return result;
		let taken: number[];
		try {
			taken = (await this.readRules()).map((r) => Number(r.meta?.priority ?? 0));
		} catch (error) {
			for (const e of plan.add) result.failed.push({ key: e.key, ref: null, error: asProviderError(error) });
			return result;
		}
		const [lo, hi] = PRIORITY_RANGE.azure_nsg;
		const priorities = freePriorities(taken, Math.max(this.config.priorityBase ?? lo, lo), plan.add.length, hi);
		for (const [i, entry] of plan.add.entries()) {
			const name = nsgRuleName(entry.key);
			try {
				if (priorities[i] === undefined) throw new ProviderError("quota", false, "no free NSG priority");
				await this.request("PUT", `${this.resourceUrl}/securityRules/${encodeURIComponent(name)}`, {
					properties: {
						description: `${OWNED_MARK}:${entry.key} ${entry.label}`.slice(0, 140),
						priority: priorities[i],
						direction: "Inbound",
						access: "Deny",
						protocol: "*",
						sourceAddressPrefix: asCidr(entry.actor.value),
						sourcePortRange: "*",
						destinationAddressPrefix: "*",
						destinationPortRange: "*",
					},
				});
				result.added[entry.key] = name;
			} catch (error) {
				result.failed.push({ key: entry.key, ref: null, error: asProviderError(error) });
			}
		}
		return result;
	}
}
