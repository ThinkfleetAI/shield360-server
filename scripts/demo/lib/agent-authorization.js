// SHIELD: agent authorization — the demo's agents under one permission model.
//
// The five Northwind agents (postgres.js and data-gateway.js) as an
// administrator would have them a few weeks in:
//
//   support-assistant     enrolled, high risk, owned by Customer Support; may not
//                         ask for more (elevation off); a model outside its list
//                         was denied
//   analytics-copilot     enrolled, owned by Data Science; reviewed, one unused
//                         grant removed; a past, lapsed model elevation
//   release-notes-writer  enrolled, owned by Engineering; its access review is
//                         overdue, and it waits for approval to open GitHub
//                         issues (a pending elevation)
//   orders-analyst        kill switch pulled two days ago after it tried to
//                         write to the orders replica: token revoked, grant
//                         lapsed, its open elevation cancelled
//   support-triage-bot    enrolled last, low risk; reads the handbook only
//
// Every agent has an owner and a purpose, and the one late review is inside
// the two-week grace, so the agents.authorized check reads "met" today (as
// compliance.js records it): the late review shows as an alert and a flag.
//
// Deterministic for a seed and a time: the nightly reset (DEMO_TABLES) clears
// every row and the seeder writes the same ones again. Names, codes and user
// ids only; no token, argument or prompt.

const { createHash } = require("crypto");
const { demoColleagues } = require("./colleagues");

const DAY = 86_400_000;
const HOUR = 3_600_000;

const version = (seed) => createHash("sha256").update(`demo-policy:${seed}`).digest("hex").slice(0, 12);

function ownersOf(world) {
	const colleagues = demoColleagues(world);
	const by = (dept) => colleagues.find((c) => c.person.department === dept);
	const legal = colleagues.filter((c) => c.person.department === "Legal");
	return {
		support: by("Customer Support"),
		data: by("Data Science"),
		engineering: by("Engineering"),
		product: by("Product"),
		approver: legal[0],
	};
}

/**
 * The agent authorization records. `ids` are the demo's ids; returns rows for
 * agentAuthorizationProfile, agentAuthorizationDecision, agentElevationRequest
 * and agentAccessReview, plus the changes it makes to the agents and grants
 * postgres.js and data-gateway.js build (actions, purposes, the kill switch).
 */
function buildAgentAuthorization(world, ids, now) {
	const cfg = ids.databaseConfigId;
	const at = (msAgo) => new Date(now - msAgo);
	const o = ownersOf(world);
	const owner = (c) => (c ? c.id : ids.userId);
	const killedAt = at(2 * DAY);

	const profile = (agentId, p) => ({
		id: `demo_authz_${agentId.replace("demo_agent_", "")}`,
		databaseConfigId: cfg,
		agentId,
		riskTier: "medium",
		models: [],
		destinations: [],
		dailySpendUsd: null,
		monthlySpendUsd: null,
		environments: ["production"],
		requireKnownDelegator: false,
		elevationAllowed: true,
		reviewIntervalDays: 90,
		killReason: "",
		createdByUserId: ids.userId,
		updatedByUserId: ids.userId,
		createdAt: at(60 * DAY),
		updatedAt: at(9 * DAY),
		...p,
	});

	const profiles = [
		profile("demo_agent_support", {
			ownerUserId: owner(o.support),
			purpose: "Answers customer questions from the CRM and ticket history; reads customer records masked, never card numbers.",
			riskTier: "high",
			models: ["gpt-4o-mini", "claude-haiku-4-5"],
			destinations: ["api.zendesk.com"],
			dailySpendUsd: 25,
			monthlySpendUsd: 400,
			requireKnownDelegator: true,
			elevationAllowed: false,
			lastReviewedAt: at(20 * DAY),
		}),
		profile("demo_agent_copilot", {
			ownerUserId: owner(o.data),
			purpose: "Answers sales and workforce questions with aggregates for the analytics team; no personal data.",
			models: ["gpt-4.1", "o4-mini"],
			dailySpendUsd: 15,
			monthlySpendUsd: 300,
			lastReviewedAt: at(30 * DAY),
		}),
		profile("demo_agent_release", {
			ownerUserId: owner(o.engineering),
			purpose: "Drafts release notes from merged pull requests for the product team to edit.",
			riskTier: "low",
			models: ["gpt-4o-mini"],
			destinations: ["api.github.com"],
			dailySpendUsd: 5,
			monthlySpendUsd: 60,
			// Due 10 days ago: the overdue review.
			lastReviewedAt: at(100 * DAY),
			createdAt: at(110 * DAY),
		}),
		profile("demo_agent_analyst", {
			ownerUserId: owner(o.product),
			purpose: "Answers questions about order trends from the read-only orders replica.",
			models: ["gpt-4o-mini"],
			dailySpendUsd: 10,
			monthlySpendUsd: 150,
			elevationAllowed: false,
			lastReviewedAt: at(45 * DAY),
			killedAt,
			killedByUserId: owner(o.engineering),
			killReason: "Tried to run statements that change data on the orders replica.",
		}),
		profile("demo_agent_triage", {
			ownerUserId: owner(o.support),
			purpose: "Labels and routes incoming support tickets using the handbook's routing rules.",
			riskTier: "low",
			models: ["gpt-4o-mini"],
			dailySpendUsd: 3,
			monthlySpendUsd: 50,
			lastReviewedAt: null,
			createdAt: at(25 * DAY),
		}),
	];

	const pendingId = "demo_elev_release_issue";
	const elevations = [
		{
			id: pendingId,
			databaseConfigId: cfg,
			agentId: "demo_agent_release",
			requesterUserId: owner(o.engineering),
			requestedVia: "agent",
			onBehalfOfUserId: null,
			dimension: "tool",
			resourceId: "demo_tool_github",
			tool: "create_issue",
			action: "write",
			target: "github.create_issue",
			justification: "Open a follow-up issue for each breaking change found while drafting the release notes.",
			requestedHours: 8,
			status: "submitted",
			createdAt: at(3 * HOUR),
			updatedAt: at(3 * HOUR),
		},
		{
			id: "demo_elev_copilot_opus",
			databaseConfigId: cfg,
			agentId: "demo_agent_copilot",
			requesterUserId: owner(o.data),
			requestedVia: "user",
			onBehalfOfUserId: null,
			dimension: "model",
			action: "",
			target: "claude-opus-4-1",
			justification: "Quarter-end board pack: longer reasoning over the revenue aggregates for one day.",
			requestedHours: 24,
			status: "approved",
			riskRating: "medium",
			reviewerUserId: owner(o.approver),
			decidedAt: at(12 * DAY),
			grantExpiresAt: at(11 * DAY),
			createdAt: at(12 * DAY + 2 * HOUR),
			updatedAt: at(12 * DAY),
		},
		{
			id: "demo_elev_analyst_execute",
			databaseConfigId: cfg,
			agentId: "demo_agent_analyst",
			requesterUserId: owner(o.product),
			requestedVia: "agent",
			onBehalfOfUserId: null,
			dimension: "tool",
			resourceId: "demo_tool_postgres",
			tool: "execute",
			action: "write",
			target: "orders-db.execute",
			justification: "Backfill the missing region on last week's orders.",
			requestedHours: 4,
			status: "cancelled",
			decidedAt: killedAt,
			createdAt: at(2 * DAY + 3 * HOUR),
			updatedAt: killedAt,
		},
	];

	const reviews = [
		{ id: "demo_review_support", agentId: "demo_agent_support", reviewerUserId: owner(o.support), outcome: "attested", findings: [], removedGrants: 0, notes: "Masking and denied fields checked against the support runbook.", policyVersion: version("support:20"), createdAt: at(20 * DAY) },
		{
			id: "demo_review_copilot",
			agentId: "demo_agent_copilot",
			reviewerUserId: owner(o.data),
			outcome: "changed",
			findings: [{ agentId: "demo_agent_copilot", agentName: "analytics-copilot", issue: "unused-grant", grantId: "demo_grant_copilot_docs", resourceKind: "tool_resource", resourceId: "demo_tool_docs", resourceName: "Internal docs", lastUsedAt: null }],
			removedGrants: 1,
			notes: "Removed the handbook search it never used.",
			policyVersion: version("copilot:30"),
			createdAt: at(30 * DAY),
		},
		{ id: "demo_review_release", agentId: "demo_agent_release", reviewerUserId: owner(o.engineering), outcome: "attested", findings: [], removedGrants: 0, notes: "", policyVersion: version("release:100"), createdAt: at(100 * DAY) },
		{ id: "demo_review_analyst", agentId: "demo_agent_analyst", reviewerUserId: owner(o.product), outcome: "attested", findings: [], removedGrants: 0, notes: "", policyVersion: version("analyst:45"), createdAt: at(45 * DAY) },
	].map((r) => ({ ...r, databaseConfigId: cfg }));

	const v = {
		support: version("support:now"),
		copilot: version("copilot:now"),
		release: version("release:now"),
		analystBefore: version("analyst:before"),
		analyst: version("analyst:killed"),
		triage: version("triage:now"),
	};
	const helper = o.support ? o.support.id : null;
	// [agentId, agentName, point, dimension, target, action, outcome, reason, version, ago, extra]
	const specs = [
		["demo_agent_support", "support-assistant", "mcp_gateway", "data", "data.query", "read", "allow", "data_authorized", v.support, 2 * HOUR, { onBehalfOfUserId: helper }],
		["demo_agent_support", "support-assistant", "data_gateway", "data", "customers", "", "allow", "data_authorized", v.support, 2 * HOUR - 1000, { onBehalfOfUserId: helper }],
		["demo_agent_support", "support-assistant", "ai_proxy", "model", "gpt-4o-mini", "", "allow", "model_approved", v.support, 2 * HOUR - 5000, { costUsd: 0.04, onBehalfOfUserId: helper }],
		["demo_agent_support", "support-assistant", "ai_proxy", "model", "gpt-4.1", "", "deny", "model_not_approved", v.support, 5 * HOUR, {}],
		["demo_agent_support", "support-assistant", "ai_proxy", "destination", "api.zendesk.com", "write", "allow", "destination_approved", v.support, 6 * HOUR, {}],
		["demo_agent_support", "support-assistant", "mcp_gateway", "delegation", "internal-docs.get_page", "read", "deny", "delegator_unknown", v.support, 26 * HOUR, { onBehalfOfRef: "ref_5f1c0a9b2e7d4c31" }],
		["demo_agent_copilot", "analytics-copilot", "data_gateway", "data", "orders", "", "allow", "data_authorized", v.copilot, 7 * HOUR, {}],
		["demo_agent_copilot", "analytics-copilot", "ai_proxy", "model", "gpt-4.1", "", "allow", "model_approved", v.copilot, 7 * HOUR - 2000, { costUsd: 0.31 }],
		["demo_agent_copilot", "analytics-copilot", "ai_proxy", "spend", "o4-mini", "", "deny", "daily_limit", v.copilot, 3 * DAY, {}],
		["demo_agent_release", "release-notes-writer", "mcp_gateway", "tool", "github.list_pull_requests", "read", "allow", "granted", v.release, 4 * HOUR, {}],
		["demo_agent_release", "release-notes-writer", "mcp_gateway", "tool", "github.create_issue", "write", "needs_approval", "no_grant", v.release, 3 * HOUR + 60_000, { elevationId: pendingId }],
		["demo_agent_analyst", "orders-analyst", "mcp_gateway", "tool", "orders-db.query", "read", "allow", "granted", v.analystBefore, 2 * DAY + 4 * HOUR, {}],
		["demo_agent_analyst", "orders-analyst", "mcp_gateway", "tool", "orders-db.execute", "write", "deny", "no_grant", v.analystBefore, 2 * DAY + 3 * HOUR + 60_000, { elevationId: "demo_elev_analyst_execute" }],
		["demo_agent_analyst", "orders-analyst", "ai_proxy", "status", "gpt-4o-mini", "", "deny", "kill_switch", v.analyst, 30 * HOUR, {}],
		["demo_agent_triage", "support-triage-bot", "mcp_gateway", "tool", "internal-docs.search", "read", "allow", "granted", v.triage, 9 * HOUR, {}],
	];
	const decisions = specs.map(([agentId, agentName, point, dimension, target, action, outcome, reason, policyVersion, ago, extra], i) => ({
		id: `demo_authz_decision_${String(i + 1).padStart(2, "0")}`,
		databaseConfigId: cfg,
		agentId,
		agentName,
		point,
		dimension,
		target,
		action,
		outcome,
		reason,
		policyVersion,
		environment: "production",
		costUsd: 0,
		...extra,
		createdAt: at(ago),
	}));

	// What the agents and grants built elsewhere look like under this model.
	const grantPatches = {
		demo_grant_1: { actions: ["read"], purpose: "Search the handbook for the routing rules." },
		demo_grant_2: { actions: ["read"], purpose: "Read merged pull requests to draft release notes." },
		demo_grant_3: { actions: ["read"], purpose: "Read-only order queries.", expiresAt: killedAt },
	};
	const agentPatches = { demo_agent_analyst: { revokedAt: killedAt } };
	return { profiles, decisions, elevations, reviews, grantPatches, agentPatches };
}

module.exports = { buildAgentAuthorization };
