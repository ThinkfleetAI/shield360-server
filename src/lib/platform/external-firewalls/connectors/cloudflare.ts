import { OWNED_MARK } from "../model";
import { ProviderError, liveHttpDeps, providerRequest, sanitizeDetail, type HttpDeps } from "../http";
import { ownedKey } from "../planner";
import type { ApplyResult, DesiredEntry, ExternalFirewallConnector, Plan, RemoteRule } from "./types";

// SHIELD: external firewalls — Cloudflare WAF custom rules on one zone.
//
// Least privilege: an API token with only "Zone → Zone WAF → Edit" on the
// one zone. Shield360 writes one custom rule per entry in the zone's
// http_request_firewall_custom phase, with a description starting
// "shield360:<key>", and removes only rules carrying that description.
// Custom rules are counted against the zone plan's limit (5 on Free, 20 on
// Pro, 100 on Business); past it Cloudflare refuses and the entry fails with
// a plain "limit reached" issue.

const API = "https://api.cloudflare.com/client/v4";
const PHASE = "http_request_firewall_custom";

type CfRule = { id?: string; description?: string; action?: string; expression?: string; enabled?: boolean };
type CfRuleset = { id: string; rules?: CfRule[] };

export function actorExpression(entry: Pick<DesiredEntry, "actor">): string {
	const { kind, value } = entry.actor;
	if (kind === "ip") return `ip.src in {${value}}`;
	if (kind === "asn") return `ip.src.asnum eq ${Number(value)}`;
	if (kind === "country") return `ip.src.country eq "${value}"`;
	throw new ProviderError("rejected", false, "actor not supported");
}

/** The rule expression. Paths are validated (model.ts isPath): no quotes or backslashes can reach here. */
export function cloudflareExpression(entry: Pick<DesiredEntry, "actor" | "paths">): string {
	const actor = actorExpression(entry);
	if (!entry.paths.length) return actor;
	const paths = entry.paths.map((p) => `starts_with(http.request.uri.path, "${p}")`).join(" or ");
	return `(${actor}) and (${paths})`;
}

function classify(status: number, body: unknown) {
	const errors = (body as { errors?: { code?: number; message?: string }[] } | null)?.errors ?? [];
	const first = errors[0];
	const text = `${first?.message ?? ""}`.toLowerCase();
	const detail = sanitizeDetail(first ? `${first.code ?? ""} ${first.message ?? ""}` : `HTTP ${status}`);
	if (/exceed|maximum number|limit/.test(text)) return { code: "quota" as const, retryable: false, detail };
	if (status === 400 && /authenticat|token/.test(text)) return { code: "auth_failed" as const, retryable: false, detail };
	return null;
}

export class CloudflareConnector implements ExternalFirewallConnector {
	readonly provider = "cloudflare" as const;

	constructor(
		private readonly firewallId: string,
		private readonly config: { zoneId: string },
		private readonly token: string,
		private readonly deps: HttpDeps = liveHttpDeps
	) {}

	private request(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, accept?: number[]) {
		return providerRequest(
			{
				limiterKey: `cloudflare:${this.config.zoneId}`,
				url: `${API}${path}`,
				method,
				headers: { authorization: `Bearer ${this.token}` },
				body: body === undefined ? undefined : JSON.stringify(body),
				idempotent: method !== "POST" && method !== "PUT",
				accept,
				classify,
			},
			this.deps
		);
	}

	/** The zone's custom-rules ruleset, or null when the zone has none yet. */
	private async entrypoint(): Promise<CfRuleset | null> {
		const res = await this.request("GET", `/zones/${this.config.zoneId}/rulesets/phases/${PHASE}/entrypoint`, undefined, [404]);
		if (res.status === 404) {
			const codes = ((res.body as { errors?: { code?: number }[] } | null)?.errors ?? []).map((e) => e.code);
			// 10003: "could not find entrypoint ruleset" — a zone with no custom rules yet.
			if (codes.includes(10003)) return null;
			throw new ProviderError("not_found", false, sanitizeDetail(codes.join(" ") || "zone"));
		}
		return ((res.body as { result?: CfRuleset } | null)?.result ?? null) as CfRuleset | null;
	}

	async test(): Promise<void> {
		await this.entrypoint();
	}

	async readRules(): Promise<RemoteRule[]> {
		const ruleset = await this.entrypoint();
		return (ruleset?.rules ?? []).map((r) => {
			const key = ownedKey(r.description);
			return {
				ref: String(r.id ?? ""),
				name: (r.description ?? "").slice(0, 120) || String(r.id ?? ""),
				owned: !!key,
				key,
				action: String(r.action ?? ""),
				summary: (r.expression ?? "").slice(0, 300),
				meta: { rulesetId: ruleset!.id },
			};
		});
	}

	private ruleFor(entry: DesiredEntry): CfRule {
		return {
			description: `${OWNED_MARK}:${entry.key} ${entry.label}`.slice(0, 500),
			expression: cloudflareExpression(entry),
			action: entry.action === "challenge" ? "managed_challenge" : "block",
			enabled: true,
		};
	}

	async apply(plan: Plan): Promise<ApplyResult> {
		const result: ApplyResult = { added: {}, removed: [], failed: [] };
		for (const rule of plan.remove) {
			if (!rule.owned || !rule.key) continue;
			try {
				await this.request("DELETE", `/zones/${this.config.zoneId}/rulesets/${rule.meta?.rulesetId}/rules/${rule.ref}`, undefined, [404]);
				result.removed.push(rule.ref);
			} catch (error) {
				result.failed.push({ key: rule.key, ref: rule.ref, error: asProviderError(error) });
			}
		}
		if (!plan.add.length) return result;
		let ruleset: CfRuleset | null;
		try {
			ruleset = await this.entrypoint();
		} catch (error) {
			for (const entry of plan.add) result.failed.push({ key: entry.key, ref: null, error: asProviderError(error) });
			return result;
		}
		for (const entry of plan.add) {
			const rule = this.ruleFor(entry);
			try {
				let rules: CfRule[];
				if (!ruleset) {
					// No custom rules on the zone yet: creating the phase's ruleset with ours loses nothing.
					const res = await this.request("PUT", `/zones/${this.config.zoneId}/rulesets/phases/${PHASE}/entrypoint`, { rules: [rule] });
					ruleset = ((res.body as { result?: CfRuleset })?.result ?? null) as CfRuleset | null;
					rules = ruleset?.rules ?? [];
				} else {
					const res = await this.request("POST", `/zones/${this.config.zoneId}/rulesets/${ruleset.id}/rules`, rule);
					rules = ((res.body as { result?: CfRuleset })?.result?.rules ?? []) as CfRule[];
				}
				const written = rules.find((r) => ownedKey(r.description) === entry.key);
				result.added[entry.key] = String(written?.id ?? "");
			} catch (error) {
				result.failed.push({ key: entry.key, ref: null, error: asProviderError(error) });
			}
		}
		return result;
	}
}

export function asProviderError(error: unknown): ProviderError {
	return error instanceof ProviderError ? error : new ProviderError("unavailable", true, "unexpected");
}
