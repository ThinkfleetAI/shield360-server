import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import {
	DEFAULT_ENVIRONMENT,
	ELEVATABLE,
	type AgentState,
	type AuthzRequest,
	type Decision,
	type Dimension,
	type ElevationGrant,
	type ExtensionTarget,
	type GrantState,
	type Outcome,
	type Reason,
	type ToolAction,
	type ToolTarget,
	delegatedScopeOf,
} from "./types";
import { checkAgentSpend } from "./spend";

// SHIELD: agent authorization — the single decision function.
//
// Every enforcement point (the MCP gateway, the data gateway, the AI proxy)
// and the simulator ask this one function, with the agent's state loaded once
// (state.ts). Pure: no database, no clock but the one passed in, so every rule
// is tested on its own.
//
// Order, first answer wins:
//
//   1. the agent's token revoked, or its kill switch pulled   → deny
//   2. enrolled: the run context is not one it may act in     → deny
//   3. acting for a person: Shield360 knows them and they may
//      not have an agent take this action (agent_delegation.*) → deny;
//      a person it does not know, when the profile requires one → deny
//   4. the dimension itself: tool grant and action scope, data
//      authorization and classes, approved model and spend
//      limits, approved destination                           → allow, or
//      deny / needs approval when the scope could be elevated
//
// An agent with no profile is "not enrolled": its tool grants and data
// authorizations decide as they always have; models and destinations, which
// need an owner's say, are denied.

const NEEDS_APPROVAL_REASONS: readonly Reason[] = ["no_grant", "grant_expired", "action_not_granted", "model_not_approved", "destination_not_approved"];

/** A fingerprint of everything that can change a decision for this agent. Twelve hex characters. */
export function policyVersion(state: AgentState): string {
	const p = state.profile;
	const canonical = {
		revoked: state.agent.revokedAt,
		profile: p
			? {
					models: [...p.models].sort(),
					destinations: [...p.destinations].sort(),
					daily: p.dailySpendUsd,
					monthly: p.monthlySpendUsd,
					environments: [...p.environments].sort(),
					requireKnownDelegator: p.requireKnownDelegator,
					elevationAllowed: p.elevationAllowed,
					killedAt: p.killedAt,
				}
			: null,
		grants: [...state.grants]
			.sort((a, b) => a.id.localeCompare(b.id))
			.map((g) => [g.id, g.resourceKind, g.resourceId, g.allTools, [...g.tools].sort(), [...g.actions].sort(), g.expiresAt]),
		data: [...state.dataAuthorizations]
			.sort((a, b) => a.id.localeCompare(b.id))
			.map((d) => [d.id, [...d.tables].sort(), [...d.clearClasses].sort(), [...d.maskedClasses].sort(), [...d.purposes].sort(), d.enabled]),
		elevations: [...state.elevations].sort((a, b) => a.id.localeCompare(b.id)).map((e) => [e.id, e.expiresAt]),
		orgModels: state.orgModels,
		// SHIELD: agent mandates — the terms, not what has been used of them.
		...(state.mandates?.length
			? {
					mandates: [...state.mandates]
						.sort((a, b) => a.id.localeCompare(b.id))
						.map((d) => [d.id, d.currency, d.perPaymentMinor, d.totalMinor, d.approvalAboveMinor, [...d.counterparties].sort(), d.expiresAt, d.revokedAt]),
				}
			: {}),
	};
	return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 12);
}

/** "claude-*" and "*.example.com" style matching, case-insensitive. */
export function matchesPattern(pattern: string, value: string): boolean {
	const p = pattern.trim().toLowerCase();
	const v = value.trim().toLowerCase();
	if (!p || !v) return false;
	const escaped = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
	return new RegExp(`^${escaped}$`).test(v);
}

/** "anthropic/claude-x" → { provider: "anthropic", name: "claude-x" }; a bare name has no provider of its own. */
function splitModel(value: string): { provider: string; name: string } {
	const v = value.trim().toLowerCase();
	const slash = v.lastIndexOf("/");
	return slash > 0 ? { provider: v.slice(0, slash), name: v.slice(slash + 1) } : { provider: "", name: v };
}

/**
 * The provider a model call is for: the model's own prefix, or the provider
 * the caller named. Null when the two disagree ("openai/gpt-4o" said to be
 * for "acme"): such a call is never matched by a provider-qualified rule.
 */
export function providerOf(model: string, provider?: string | null): string | null {
	const own = splitModel(model).provider;
	const said = (provider || "").trim().toLowerCase();
	if (own && said && own !== said) return null;
	return own || said;
}

/**
 * A model against a list of names or patterns. A pattern that names a
 * provider ("openai/gpt-4o", "anthropic/*") matches only a call for that
 * provider, and only when the call's provider is known and consistent. A bare
 * pattern ("gpt-4o", "claude-*") matches the model's own name whichever
 * provider serves it — but not when the call's provider and the model's
 * prefix disagree, where only the full name may match.
 */
export function modelListed(patterns: string[], model: string, provider?: string | null): boolean {
	const { name } = splitModel(model);
	const effective = providerOf(model, provider);
	return patterns.some((raw) => {
		const pattern = raw.trim().toLowerCase();
		if (!pattern) return false;
		if (pattern.includes("/")) {
			const p = splitModel(pattern);
			if (!effective) return false;
			return matchesPattern(p.provider, effective) && matchesPattern(p.name, name);
		}
		if (effective === null) return matchesPattern(pattern, model);
		return matchesPattern(pattern, name);
	});
}

/** A host against a list: exact, or "*.example.com" for any subdomain of it. */
export function hostListed(patterns: string[], host: string): boolean {
	const h = host.trim().toLowerCase().replace(/\.$/, "");
	return patterns.some((p) => {
		const pattern = p.trim().toLowerCase();
		if (pattern.startsWith("*.")) return h.endsWith(pattern.slice(1)) && h.length > pattern.length - 1;
		return pattern === h;
	});
}

const live = (expiresAt: string | null, now: Date) => !expiresAt || new Date(expiresAt).getTime() > now.getTime();

function grantCoversTool(grant: GrantState, target: ToolTarget): boolean {
	if (grant.resourceKind !== (target.resourceKind ?? "tool_resource")) return false;
	if (grant.resourceKind === "contexts") return true;
	if (grant.resourceId !== target.resourceId) return false;
	// SHIELD: Shield Protect — every tool only when said; an empty list covers nothing.
	return grant.allTools || grant.tools.includes(target.tool);
}

function elevationFor(state: AgentState, dimension: "tool" | "model" | "destination", match: (e: ElevationGrant) => boolean, now: Date) {
	return state.elevations.find((e) => e.dimension === dimension && live(e.expiresAt, now) && match(e));
}

/** The action a request needs from the person the agent acts for. */
function neededAction(request: AuthzRequest): ToolAction {
	const t = request.target;
	if (t.kind === "tool" || t.kind === "destination") return t.action;
	if (t.kind === "extension") return delegatedScopeOf(t.action);
	return "read";
}

// ---------------------------------------------------------------- resource types

/**
 * A resource type's own rule for step 4, given the agent's state and the
 * typed target. Steps 1–3 (kill switch, run context, on-behalf-of) have
 * already passed. Return allow, or a reason and whether a missing scope may
 * be asked for. An unregistered type is denied (default deny).
 *
 * `reason` names the rule's own code; `needsApproval` asks a person for this
 * one request (a payment above its mandate's approval threshold), whether or
 * not the agent may ask for elevations.
 */
export type ResourceTypeVerdict = { allow: true; reason?: Reason } | { allow: false; elevatable?: boolean; needsApproval?: boolean; reason?: Reason };
export type ResourceTypeEvaluator = (state: AgentState, target: ExtensionTarget, now: Date) => ResourceTypeVerdict;

const evaluators = new Map<string, ResourceTypeEvaluator>();

/** Plugs in a resource type (an enterprise connector, a brokered credential). Returns an unregister function. */
export function registerResourceType(type: string, evaluator: ResourceTypeEvaluator): () => void {
	evaluators.set(type, evaluator);
	return () => void evaluators.delete(type);
}

function dimensionOf(request: AuthzRequest): Dimension {
	return request.target.kind;
}

export function decide(state: AgentState, request: AuthzRequest, now: Date = new Date()): Decision {
	const m = getMessage();
	const version = policyVersion(state);
	const result = (outcome: Outcome, reason: Reason, dimension: Dimension, extra: Partial<Decision> = {}): Decision => ({
		outcome,
		reason,
		dimension,
		message: outcome === "needs_approval" ? `${m.AGENT_AUTHZ_REASONS[reason]} ${m.AGENT_AUTHZ_NEEDS_APPROVAL_HINT}` : m.AGENT_AUTHZ_REASONS[reason],
		policyVersion: version,
		...extra,
	});
	const profile = state.profile;
	const target = request.target;

	// 1. The agent itself.
	if (profile?.killedAt) return result("deny", "kill_switch", "status");
	if (state.agent.revokedAt) return result("deny", "agent_revoked", "status");

	// 2. Where it runs.
	if (profile) {
		const env = (request.environment || DEFAULT_ENVIRONMENT).trim().toLowerCase();
		const allowed = profile.environments.map((e) => e.trim().toLowerCase());
		if (!allowed.includes("*") && !allowed.includes(env)) return result("deny", "run_context", "run_context");
	}

	// 3. Whom it acts for: the intersection with what that person may have an agent do.
	const delegator = request.delegator;
	// SHIELD: delegation through hand-offs — a token that does not verify is refused, never ignored.
	if (delegator?.invalid) return result("deny", "delegation_invalid", "delegation");
	if (delegator) {
		if (!delegator.userId) {
			if (profile?.requireKnownDelegator) return result("deny", "delegator_unknown", "delegation");
		} else if (!delegator.actions.includes(neededAction(request))) {
			return result("deny", "delegator_not_permitted", "delegation");
		}
	}

	// 4. The dimension.
	const refuse = (reason: Reason, dimension: Dimension = dimensionOf(request)): Decision => {
		const elevatable =
			!!profile && profile.elevationAllowed && (ELEVATABLE as readonly string[]).includes(target.kind) && NEEDS_APPROVAL_REASONS.includes(reason);
		if (!elevatable) return result("deny", reason, dimension);
		const pending = state.pending.find(
			(p) => p.dimension === target.kind && p.target === targetName(request) && (target.kind !== "tool" || p.action === target.action)
		);
		return result("needs_approval", reason, dimension, pending ? { pendingElevationId: pending.id } : {});
	};

	if (target.kind === "extension") {
		const evaluate = evaluators.get(target.resource.type);
		if (!evaluate) return result("deny", "no_evaluator", "extension");
		const verdict = evaluate(state, target, now);
		if (verdict.allow) return result("allow", verdict.reason ?? "granted_by_extension", "extension");
		const reason = verdict.reason ?? "extension_denied";
		// The rule's own approval, not an elevation: request_access is not the way to it.
		if (verdict.needsApproval) return { ...result("needs_approval", reason, "extension"), message: m.AGENT_AUTHZ_REASONS[reason] };
		const elevatable = verdict.elevatable && !!profile?.elevationAllowed;
		return result(elevatable ? "needs_approval" : "deny", reason, "extension");
	}

	if (target.kind === "tool") {
		// The data gateway's own tools: present while a data authorization is (data-gateway/mcp.ts); each read is decided again per table.
		if (target.resourceKind === "data") {
			if (target.action !== "read" || !state.dataAuthorizations.some((a) => a.enabled)) return result("deny", "data_not_authorized", "data");
			return result("allow", "data_authorized", "data");
		}
		const covering = state.grants.filter((g) => grantCoversTool(g, target));
		const current = covering.filter((g) => live(g.expiresAt, now));
		const withAction = current.find((g) => g.actions.includes(target.action));
		if (withAction) return result("allow", profile ? "granted" : "granted_unenrolled", "tool", { grantId: withAction.id });
		if (profile) {
			const elevation = elevationFor(state, "tool", (e) => e.resourceId === target.resourceId && e.tool === target.tool && e.action === target.action, now);
			if (elevation) return result("allow", "granted_by_elevation", "tool", { elevationId: elevation.id });
		}
		if (current.length) return refuse("action_not_granted");
		if (covering.length) return refuse("grant_expired");
		return refuse("no_grant");
	}

	if (target.kind === "data") {
		const auths = state.dataAuthorizations.filter((a) => a.enabled && a.tables.includes(target.table));
		if (!auths.length) return result("deny", "data_not_authorized", "data");
		const classes = target.dataClasses;
		const fits = auths.find((a) => classes.every((c) => a.clearClasses.includes(c) || a.maskedClasses.includes(c)) && (!target.purpose || !a.purposes.length || a.purposes.includes(target.purpose)));
		if (!fits) return result("deny", "data_class_not_authorized", "data");
		return result("allow", "data_authorized", "data");
	}

	// Models and destinations need an owner's say.
	if (!profile) return result("deny", "not_enrolled", "status");

	if (target.kind === "model") {
		const listed = modelListed(profile.models, target.model, target.provider);
		// An elevation names one model literally (elevation.ts validates it): never a pattern.
		const asked = target.model.trim().toLowerCase();
		const elevation = listed ? undefined : elevationFor(state, "model", (e) => e.target.trim().toLowerCase() === asked, now);
		if (!listed && !elevation) return refuse("model_not_approved");
		const org = state.orgModels;
		// A list that could not be read denies: an outage never widens what is allowed.
		if (org?.unavailable) return result("deny", "org_list_unavailable", "model");
		if (org?.enabled) {
			const provider = providerOf(target.model, target.provider);
			// A provider list needs the call's provider: one not said (or contradicted) is not on it.
			const providerOk = !org.providers.length || (!!provider && org.providers.map((p) => p.trim().toLowerCase()).includes(provider));
			const modelOk = !org.models.length || modelListed(org.models, target.model, target.provider);
			if (!providerOk || !modelOk) return result("deny", "model_not_on_org_list", "model");
		}
		// The one spend decision (spend.ts), shared with budget enforcement. An unknown cost is refused there.
		const spend = checkAgentSpend({ dailyUsd: profile.dailySpendUsd, monthlyUsd: profile.monthlySpendUsd }, state.spend, target.estimatedCostUsd);
		if (!spend.allowed) return result("deny", spend.reason, "spend");
		return result("allow", "model_approved", "model", elevation ? { elevationId: elevation.id } : {});
	}

	// Destinations.
	if (hostListed(profile.destinations, target.host)) return result("allow", "destination_approved", "destination");
	// An elevation names one host literally (elevation.ts validates it): never a wildcard.
	const host = target.host.trim().toLowerCase().replace(/\.$/, "");
	const elevation = elevationFor(state, "destination", (e) => e.target.trim().toLowerCase() === host && (!e.action || e.action === target.action), now);
	if (elevation) return result("allow", "granted_by_elevation", "destination", { elevationId: elevation.id });
	return refuse("destination_not_approved");
}

/** How the decision log and elevation requests name what was asked for. */
export function targetName(request: AuthzRequest): string {
	const t = request.target;
	if (t.kind === "tool") return t.slug ? `${t.slug}.${t.tool}` : t.tool;
	if (t.kind === "data") return t.table;
	if (t.kind === "model") return t.model;
	if (t.kind === "extension") return `${t.resource.type}:${t.resource.id}`;
	return t.host.toLowerCase();
}
