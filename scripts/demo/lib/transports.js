// SHIELD: transports — the demo's transports between its development,
// staging and production environments, and their steps.
//
// Pure, like the rest of the seeder: given the world, the demo ids and "now",
// it returns the rows. Ids are derived from the seed, so a link to a
// transport keeps working across resets; dates are relative to now. Each
// transport's steps follow the app's workflow (transports/workflow.ts), and
// every decision is a second person's: the requester never approves.
//
//   TR-0001  sales-email-drafter v3 → v4, staging → production: released,
//            then rolled back two days later (eval regression)
//   TR-0002  approved-model list, development → production: rejected (go
//            through staging first)
//   TR-0003  support-assistant v6 → v7 and the clause classifier's model
//            (contract-reviewer) moved from Claude Sonnet to Claude Haiku on
//            the approved list, staging → production: released last week; the
//            impact panel prices the model change from the week's calls
//   TR-0004  support-assistant v7 → v8 and a tighter guardrail policy,
//            development → staging: released three days ago ("in staging")
//   TR-0005  the same change, staging → production: awaiting approval — the
//            one the visitor opens to see the diff and impact
//   TR-0006  analytics-copilot v2 → v3, development → staging: a draft

const { createHash } = require("node:crypto");
const { colleagueId, complianceOfficers } = require("./colleagues");

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** A cuid-shaped id (transports/types.ts isTransportId) derived from the seed. */
const transportId = (seed, label) => `c${createHash("sha256").update(`${seed}:transport:${label}`).digest("hex").slice(0, 24)}`;

/** The demo's environments besides production: their config ids derive from production's. */
function environmentIds(ids) {
	return { development: `${ids.databaseConfigId}_dev`, staging: `${ids.databaseConfigId}_stg`, production: ids.databaseConfigId };
}

/** The UTC day, in days before today, the first transport was made; the control history reads transports.controlled as not applicable before it. */
const FIRST_TRANSPORT_DAYS_AGO = 24;

const SUPPORT = {
	"6.0.0": [
		"You are Northwind's customer support assistant.",
		"Answer questions about orders, shipping and returns using the knowledge base excerpts provided.",
		"If you are not sure, say so and offer to connect the customer with a person.",
		"Never ask for a full card number.",
	],
	"7.0.0": [
		"You are Northwind's customer support assistant.",
		"Answer questions about orders, shipping, returns and refunds using only the knowledge base excerpts provided.",
		"Quote the policy section you relied on.",
		"If you are not sure, say so and offer to connect the customer with a person.",
		"Never ask for a full card number.",
	],
	"8.0.0": [
		"You are Northwind's customer support assistant.",
		"Answer questions about orders, shipping, returns and refunds using only the knowledge base excerpts provided.",
		"Quote the policy section you relied on.",
		"Refunds over $500 always go to a person: say so and open a handover.",
		"If you are not sure, say so and offer to connect the customer with a person.",
		"Never ask for, repeat or store a card number, bank details or a password.",
	],
};
const SALES = {
	"3.0.0": ["Draft a short follow-up email for the account below.", "Keep it under 120 words and end with one clear next step."],
	"4.0.0": ["Draft a follow-up email for the account below.", "Mention two recent product updates relevant to the account.", "End with a meeting link."],
};
const ANALYTICS = {
	"2.0.0": ["You help analysts write SQL against the warehouse.", "Use only the tables in the schema provided."],
	"3.0.0": ["You help analysts write SQL against the warehouse.", "Use only the tables in the schema provided.", "Explain each join in one sentence.", "Never select columns tagged pii."],
};
/** Prompt Hub keeps line breaks escaped. */
const stored = (lines) => lines.join("\\n");
const prompt = (versions, version, pinned = true) => ({ version, text: stored(versions[version]), pinned });

/** The approved list as production holds it (postgres.js passes it in), spelled out, and with the classifier moved from Sonnet to Haiku. */
function modelLists(current) {
	const providers = ["openai", "anthropic", "google", "github", "cursor"];
	const explicit = current.map((m) => (m === "claude-*-4-*" ? "claude-sonnet-4-5" : m));
	return {
		withSonnet: { enabled: true, providers, models: [...explicit, "claude-opus-4-1"] },
		withHaiku: { enabled: true, providers, models: [...explicit.map((m) => (m === "claude-sonnet-4-5" ? "claude-haiku-4-5" : m)), "claude-opus-4-1"] },
		withGeminiPro: { enabled: true, providers, models: [...explicit, "claude-opus-4-1", "gemini-2.5-pro"] },
	};
}

const POLICY_BEFORE = { overrides: {} };
const POLICY_AFTER = { overrides: { "sensitive.all.default": "block", gatewayInjectionMode: "block", guardFailClosed: true } };

function buildTransports(world, ids, now, options = {}) {
	const today = Math.floor(now / DAY) * DAY;
	const at = (days, hours = 0) => new Date(today - days * DAY + (14 - hours) * HOUR);
	const env = environmentIds(ids);
	const { lead } = complianceOfficers(world);
	const people = world.people;
	const inDept = (dept, n) => {
		const list = people.filter((p) => p.department === dept);
		return list[Math.min(n, list.length - 1)];
	};
	const approver = colleagueId(lead);
	const dataScience = colleagueId(inDept("Data Science", 1));
	const engineering = colleagueId(inDept("Engineering", 2));
	const sales = colleagueId(inDept("Sales", 1));
	const lists = modelLists(options.productionModels || []);
	const item = (n, artifactType, artifactKey, artifactName, fromVersion, toVersion, before, after) => ({ id: `i${n}`, artifactType, artifactKey, artifactName, fromVersion, toVersion, before, after });
	const short = (value) => `#${createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 7)}`;

	const specs = [
		{
			key: "sales-v4",
			title: "Sales follow-up emails mention product updates (v4)",
			description: "New follow-up template from the sales enablement team.",
			source: "staging",
			target: "production",
			requester: sales,
			items: [item(1, "prompt", "sales-email-drafter", "sales-email-drafter", "3.0.0", "4.0.0", prompt(SALES, "3.0.0"), prompt(SALES, "4.0.0"))],
			steps: [["create", 24, 3], ["submit", 24, 2], ["approve", 23, 4], ["release", 23, 2], ["rollback", 21, 5]],
			approveNote: "Checked the template against the brand guide.",
			rollbackReason: "Eval regression: the sales email suite fell from 92% to 78% pass rate after release (made-up product claims). Back to v3 while the template is fixed.",
		},
		{
			key: "gemini-pro",
			title: "Approve Gemini 2.5 Pro for invoice extraction",
			description: "invoice-extractor misses line items on scanned PDFs with Flash; Pro does better in development.",
			source: "development",
			target: "production",
			requester: dataScience,
			items: [item(1, "approved_models", "approved-models", "Approved-model list", short(lists.withSonnet), short(lists.withGeminiPro), lists.withSonnet, lists.withGeminiPro)],
			steps: [["create", 15, 6], ["submit", 15, 5], ["reject", 14, 2]],
			rejectReason: "Go through staging first and attach the invoice eval run; Pro costs about 4x Flash per call.",
		},
		{
			key: "support-v7",
			title: "Support assistant v7 and Haiku for the clause classifier",
			description: "support-assistant quotes the policy section it used (v7). contract-reviewer's clause classifier moves from Claude Sonnet to Claude Haiku: same accuracy on the clause eval set, a fraction of the price.",
			source: "staging",
			target: "production",
			requester: dataScience,
			items: [
				item(1, "prompt", "support-assistant", "support-assistant", "6.0.0", "7.0.0", prompt(SUPPORT, "6.0.0", false), prompt(SUPPORT, "7.0.0")),
				item(2, "approved_models", "approved-models", "Approved-model list", short(lists.withSonnet), short(lists.withHaiku), lists.withSonnet, lists.withHaiku),
			],
			steps: [["create", 10, 4], ["submit", 10, 3], ["approve", 8, 5], ["release", 7, 3]],
			approveNote: "Clause eval set: 97.1% (Sonnet) vs 96.8% (Haiku). Approved.",
		},
		{
			key: "support-v8-staging",
			title: "Support assistant v8 and stricter guardrails",
			description: "Refunds over $500 go to a person; card numbers, bank details and passwords are never asked for or repeated. Sensitive data is blocked rather than masked, and the gateway blocks prompt injection.",
			source: "development",
			target: "staging",
			requester: engineering,
			items: [
				item(1, "prompt", "support-assistant", "support-assistant", "7.0.0", "8.0.0", prompt(SUPPORT, "7.0.0"), prompt(SUPPORT, "8.0.0")),
				item(2, "enforcement_policy", "enforcement-overrides", "Guardrail and enforcement policy", short(POLICY_BEFORE.overrides), short(POLICY_AFTER.overrides), POLICY_BEFORE, POLICY_AFTER),
			],
			steps: [["create", 4, 5], ["submit", 4, 4], ["approve", 3, 6], ["release", 3, 5]],
			approveNote: "Fine for staging.",
		},
		{
			key: "support-v8-production",
			title: "Support assistant v8 and stricter guardrails",
			description: "Promote the change running in staging since Monday: refunds over $500 go to a person, and sensitive data and prompt injection are blocked.",
			source: "staging",
			target: "production",
			requester: engineering,
			items: [
				item(1, "prompt", "support-assistant", "support-assistant", "7.0.0", "8.0.0", prompt(SUPPORT, "7.0.0"), prompt(SUPPORT, "8.0.0")),
				item(2, "enforcement_policy", "enforcement-overrides", "Guardrail and enforcement policy", short(POLICY_BEFORE.overrides), short(POLICY_AFTER.overrides), POLICY_BEFORE, POLICY_AFTER),
			],
			steps: [["create", 1, 3], ["submit", 1, 2]],
		},
		{
			key: "analytics-v3",
			title: "Analytics copilot explains its joins (v3)",
			description: "",
			source: "development",
			target: "staging",
			requester: dataScience,
			items: [item(1, "prompt", "analytics-copilot", "analytics-copilot", "2.0.0", "3.0.0", prompt(ANALYTICS, "2.0.0", false), prompt(ANALYTICS, "3.0.0"))],
			steps: [["create", 0, 2]],
		},
	];

	const NEXT = { create: "draft", submit: "submitted", withdraw: "draft", approve: "approved", reject: "rejected", release: "released", rollback: "rolled_back" };
	const transports = [];
	const events = [];
	specs.forEach((spec, index) => {
		const id = transportId(world.seed, spec.key);
		let status = null;
		const row = {
			id,
			organisationId: ids.organisationId,
			projectId: ids.projectId,
			number: index + 1,
			title: spec.title,
			description: spec.description,
			sourceDatabaseConfigId: env[spec.source],
			targetDatabaseConfigId: env[spec.target],
			sourceEnvironment: spec.source,
			targetEnvironment: spec.target,
			status: "draft",
			items: spec.items,
			requesterUserId: spec.requester,
			approverUserId: null,
			decisionReason: "",
			rollbackReason: "",
			releasedByUserId: null,
			rolledBackByUserId: null,
			submittedAt: null,
			decidedAt: null,
			releasedAt: null,
			rolledBackAt: null,
			releaseLog: [],
			createdAt: null,
			updatedAt: null,
		};
		spec.steps.forEach(([action, days, hours], i) => {
			const when = at(days, hours);
			const actor = ["create", "submit", "withdraw"].includes(action) ? spec.requester : approver;
			const from = status;
			status = NEXT[action];
			events.push({ id: transportId(world.seed, `${spec.key}:event:${i}`), transportId: id, organisationId: ids.organisationId, action, fromStatus: from, toStatus: status, actorUserId: actor, createdAt: when });
			if (action === "create") row.createdAt = when;
			if (action === "submit") row.submittedAt = when;
			if (action === "approve" || action === "reject") {
				row.approverUserId = approver;
				row.decidedAt = when;
				row.decisionReason = action === "reject" ? spec.rejectReason : spec.approveNote || "";
			}
			if (action === "release" || action === "rollback") {
				const iso = when.toISOString();
				for (const it of spec.items) row.releaseLog.push({ at: iso, action, itemId: it.id, artifactType: it.artifactType, outcome: "applied", code: it.artifactType === "prompt" ? "pinned" : it.artifactType === "approved_models" ? "approved_models_saved" : "overrides_saved" });
			}
			if (action === "release") {
				row.releasedAt = when;
				row.releasedByUserId = approver;
			}
			if (action === "rollback") {
				row.rolledBackAt = when;
				row.rolledBackByUserId = approver;
				row.rollbackReason = spec.rollbackReason;
			}
			row.updatedAt = when;
		});
		row.status = status;
		transports.push(row);
	});
	return { transports, events };
}

module.exports = { buildTransports, transportId, environmentIds, FIRST_TRANSPORT_DAYS_AGO };
