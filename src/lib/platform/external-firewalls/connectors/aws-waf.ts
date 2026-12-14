import { OWNED_MARK } from "../model";
import { ProviderError, liveHttpDeps, providerRequest, sanitizeDetail, type HttpDeps } from "../http";
import { asCidr, freePriorities, ownedKey } from "../planner";
import { signAwsRequest } from "../sigv4";
import { liveAssumeRole, type AssumeRole } from "./aws-auth";
import { asProviderError } from "./cloudflare";
import type { ApplyResult, DesiredEntry, ExternalFirewallConnector, Plan, RemoteRule } from "./types";

// SHIELD: external firewalls — AWS WAF (wafv2) rules in one web ACL.
//
// Each entry is one web ACL rule named "shield360-<key>". An address entry
// also gets its own IP set of the same name (WAF has no inline address
// match); country and ASN entries match inline. Paths become a
// starts-with match on the URI path. Rules take the lowest free priorities
// at or above the firewall's priority base (0 unless set), so Shield360's
// blocks are evaluated before the ACL's other rules.
//
// UpdateWebACL replaces the ACL's rule list and resets optional settings
// left out, so every update sends back what GetWebACL returned, with only
// Shield360's rules added or taken away, under the ACL's lock token. A
// lock conflict (someone else changed the ACL) re-reads and tries again.

type WafRule = { Name: string; Priority: number; Action?: Record<string, unknown>; Statement?: Record<string, unknown>; [k: string]: unknown };
type WebAcl = { Name: string; Id: string; DefaultAction: unknown; Rules?: WafRule[]; VisibilityConfig: unknown; [k: string]: unknown };

/** Settings UpdateWebACL resets when left out, carried over from GetWebACL. */
const CARRIED = ["Description", "CustomResponseBodies", "CaptchaConfig", "ChallengeConfig", "TokenDomains", "AssociationConfig", "DataProtectionConfig", "OnSourceDDoSProtectionConfig", "ApplicationConfig"];

const MAX_LOCK_RETRIES = 3;
export const ruleName = (key: string) => `${OWNED_MARK}-${key}`;

function classify(_status: number, body: unknown) {
	const type = String((body as { __type?: string } | null)?.__type ?? "").split("#").pop() || "";
	const detail = sanitizeDetail(type);
	if (!type) return null;
	if (type === "WAFOptimisticLockException") return { code: "conflict" as const, retryable: false, detail };
	if (type === "WAFLimitsExceededException" || type === "WAFSubscriptionNotFoundException") return { code: "quota" as const, retryable: false, detail };
	if (type === "WAFNonexistentItemException") return { code: "not_found" as const, retryable: false, detail };
	if (type === "AccessDeniedException" || type === "WAFAssociatedItemException") return { code: "forbidden" as const, retryable: false, detail };
	if (/UnrecognizedClient|InvalidSignature|ExpiredToken|IncompleteSignature/.test(type)) return { code: "auth_failed" as const, retryable: false, detail };
	if (/Throttling|TooManyRequests/.test(type)) return { code: "rate_limited" as const, retryable: true, detail };
	if (type === "WAFUnavailableEntityException" || type === "WAFInternalErrorException") return { code: "unavailable" as const, retryable: true, detail };
	if (type === "WAFDuplicateItemException") return { code: "conflict" as const, retryable: false, detail };
	return { code: "rejected" as const, retryable: false, detail };
}

export type AwsWafConfig = { region: string; roleArn: string; scope: "REGIONAL" | "CLOUDFRONT"; webAclName: string; webAclId: string; priorityBase?: number; externalId: string };

export class AwsWafConnector implements ExternalFirewallConnector {
	readonly provider = "aws_waf" as const;

	constructor(
		private readonly firewallId: string,
		private readonly config: AwsWafConfig,
		private readonly deps: HttpDeps = liveHttpDeps,
		private readonly assumeRole: AssumeRole = liveAssumeRole
	) {}

	private async call<T = Record<string, unknown>>(operation: string, payload: Record<string, unknown>, idempotent: boolean): Promise<T> {
		const credentials = await this.assumeRole({ roleArn: this.config.roleArn, externalId: this.config.externalId, region: this.config.region, sessionName: `shield360-fw-${this.firewallId}` });
		const url = `https://wafv2.${this.config.region}.amazonaws.com/`;
		const body = JSON.stringify(payload);
		const res = await providerRequest(
			{
				limiterKey: `aws_waf:${this.config.roleArn}:${this.config.region}`,
				url,
				method: "POST",
				headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `AWSWAF_20190729.${operation}` },
				body,
				idempotent,
				classify,
				sign: (headers) => signAwsRequest({ method: "POST", url, headers, body, service: "wafv2", region: this.config.region, credentials, now: new Date(this.deps.now()) }),
			},
			this.deps
		);
		return (res.body ?? {}) as T;
	}

	private getAcl() {
		return this.call<{ WebACL: WebAcl; LockToken: string }>("GetWebACL", { Name: this.config.webAclName, Scope: this.config.scope, Id: this.config.webAclId }, true);
	}

	async test(): Promise<void> {
		await this.getAcl();
	}

	async readRules(): Promise<RemoteRule[]> {
		const { WebACL } = await this.getAcl();
		return (WebACL.Rules ?? []).map((r) => {
			const key = ownedKey(r.Name);
			return {
				ref: r.Name,
				name: r.Name,
				owned: !!key,
				key,
				action: Object.keys(r.Action ?? r.OverrideAction ?? {})[0] ?? "",
				summary: Object.keys(r.Statement ?? {}).join(", ").slice(0, 200),
				meta: { priority: r.Priority },
			};
		});
	}

	/** The entry's IP set (created once; found again when it already exists). */
	private async ipSet(entry: DesiredEntry): Promise<string> {
		const name = ruleName(entry.key);
		const version = entry.actor.value.includes(":") ? "IPV6" : "IPV4";
		try {
			const res = await this.call<{ Summary?: { ARN?: string } }>(
				"CreateIPSet",
				{
					Name: name,
					Scope: this.config.scope,
					IPAddressVersion: version,
					Addresses: [asCidr(entry.actor.value)],
					Description: `Shield360 managed: ${entry.label}`.replace(/[^\w\s+=:#@/\-,.]/g, "").slice(0, 256),
					Tags: [{ Key: "managed-by", Value: "shield360" }],
				},
				false
			);
			if (res.Summary?.ARN) return res.Summary.ARN;
		} catch (error) {
			if (!(error instanceof ProviderError && error.detail === "WAFDuplicateItemException")) throw error;
		}
		const found = await this.findIpSet(name);
		if (!found) throw new ProviderError("not_found", false, "ip set");
		return found.ARN;
	}

	private async findIpSet(name: string): Promise<{ Name: string; Id: string; ARN: string; LockToken: string } | null> {
		let marker: string | undefined;
		for (let page = 0; page < 20; page++) {
			const res = await this.call<{ IPSets?: { Name: string; Id: string; ARN: string; LockToken: string }[]; NextMarker?: string }>(
				"ListIPSets",
				{ Scope: this.config.scope, Limit: 100, ...(marker ? { NextMarker: marker } : {}) },
				true
			);
			const hit = res.IPSets?.find((s) => s.Name === name);
			if (hit) return hit;
			if (!res.NextMarker) return null;
			marker = res.NextMarker;
		}
		return null;
	}

	private statementFor(entry: DesiredEntry, ipSetArn: string | null): Record<string, unknown> {
		let actor: Record<string, unknown>;
		if (entry.actor.kind === "ip") actor = { IPSetReferenceStatement: { ARN: ipSetArn } };
		else if (entry.actor.kind === "country") actor = { GeoMatchStatement: { CountryCodes: [entry.actor.value] } };
		else if (entry.actor.kind === "asn") actor = { AsnMatchStatement: { AsnList: [Number(entry.actor.value)] } };
		else throw new ProviderError("rejected", false, "actor not supported");
		if (!entry.paths.length) return actor;
		// The JSON protocol carries the search string (a blob) base64-encoded.
		const byPath = entry.paths.map((p) => ({
			ByteMatchStatement: { SearchString: Buffer.from(p, "utf8").toString("base64"), FieldToMatch: { UriPath: {} }, TextTransformations: [{ Priority: 0, Type: "NONE" }], PositionalConstraint: "STARTS_WITH" },
		}));
		const paths = byPath.length === 1 ? byPath[0] : { OrStatement: { Statements: byPath } };
		return { AndStatement: { Statements: [actor, paths] } };
	}

	async apply(plan: Plan): Promise<ApplyResult> {
		const result: ApplyResult = { added: {}, removed: [], failed: [] };
		const removing = plan.remove.filter((r) => r.owned && r.key);
		const adding: { entry: DesiredEntry; arn: string | null }[] = [];
		for (const entry of plan.add) {
			try {
				adding.push({ entry, arn: entry.actor.kind === "ip" ? await this.ipSet(entry) : null });
			} catch (error) {
				result.failed.push({ key: entry.key, ref: null, error: asProviderError(error) });
			}
		}
		if (!adding.length && !removing.length) return result;
		let lastError: ProviderError | null = null;
		for (let attempt = 0; attempt < MAX_LOCK_RETRIES; attempt++) {
			try {
				const { WebACL, LockToken } = await this.getAcl();
				const drop = new Set(removing.map((r) => r.ref));
				const kept = (WebACL.Rules ?? []).filter((r) => !(drop.has(r.Name) && ownedKey(r.Name)));
				const present = new Set(kept.map((r) => r.Name));
				const fresh = adding.filter((a) => !present.has(ruleName(a.entry.key)));
				const priorities = freePriorities(
					kept.map((r) => r.Priority),
					this.config.priorityBase ?? 0,
					fresh.length
				);
				const rules: WafRule[] = [
					...kept,
					...fresh.map((a, i) => ({
						Name: ruleName(a.entry.key),
						Priority: priorities[i],
						Action: a.entry.action === "challenge" ? { Challenge: {} } : { Block: {} },
						Statement: this.statementFor(a.entry, a.arn),
						VisibilityConfig: { SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true, MetricName: ruleName(a.entry.key) },
					})),
				];
				const carried = Object.fromEntries(CARRIED.filter((k) => WebACL[k] !== undefined).map((k) => [k, WebACL[k]]));
				await this.call(
					"UpdateWebACL",
					{ Name: WebACL.Name, Scope: this.config.scope, Id: WebACL.Id, DefaultAction: WebACL.DefaultAction, VisibilityConfig: WebACL.VisibilityConfig, Rules: rules, LockToken, ...carried },
					false
				);
				for (const a of adding) result.added[a.entry.key] = ruleName(a.entry.key);
				for (const r of removing) result.removed.push(r.ref);
				lastError = null;
				break;
			} catch (error) {
				lastError = asProviderError(error);
				if (lastError.code !== "conflict" || lastError.detail !== "WAFOptimisticLockException") break;
			}
		}
		if (lastError) {
			for (const a of adding) result.failed.push({ key: a.entry.key, ref: null, error: lastError });
			for (const r of removing) result.failed.push({ key: r.key, ref: r.ref, error: lastError });
			return result;
		}
		// The removed rules' IP sets: no longer referenced, so they can go. One
		// left behind matches nothing on its own; the next removal tries again.
		for (const r of removing) {
			try {
				const set = await this.findIpSet(r.ref);
				if (set && ownedKey(set.Name)) await this.call("DeleteIPSet", { Name: set.Name, Scope: this.config.scope, Id: set.Id, LockToken: set.LockToken }, true);
			} catch {
				// Not an enforcement problem: the rule that used it is gone.
			}
		}
		return result;
	}
}
