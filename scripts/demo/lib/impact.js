// SHIELD: the demo's AI system impact assessments (ISO/IEC 42001 A.5.2–A.5.5).
//
// Pure, like the rest of the seeder: given the world, the demo ids and "now",
// it returns the rows. Dates are relative to now and ids are derived from the
// seed, so links keep working across the nightly reset.
//
// Every AI system the app counts as in scope (lib/platform/governance/impact/
// scope.ts: the LLM applications and the gateway agents; the coding agents are
// tools in the inventory, rated low, so out of scope) has an approved
// assessment, each approved before the control history starts, so A.5.2–A.5.5
// were met throughout — except:
//
//   support-assistant   v1 approved D-330, reassessed: v2 approved D-30 (v1 superseded)
//   contract-reviewer   v1 approved D-150 with a high residual IP harm, which
//                       opened a risk; v2 submitted D-2 and in review
//   analytics-copilot   approved D-359 for a year: still approved, its yearly
//                       review falls due in REVIEW_DUE_IN_DAYS days, so the
//                       list shows "Review by" a day next week; the A.5
//                       controls stay met, and no overdue alert or finding
//
// The residual risk of each matches the risk rating the inventory records for
// the asset (postgres.js), as approving one records it there. Facts are
// counts by team, never names, as the app's pre-fill builds them.

const { createHash } = require("node:crypto");

const { colleagueId, complianceOfficers } = require("./colleagues");

const DAY = 86_400_000;
const HOUR = 3_600_000;
const stableId = (seed, label) => `c${createHash("sha256").update(`${seed}:${label}`).digest("hex").slice(0, 24)}`;
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
/** A UTC day as alerts word it (report-format.ts reportDay): "Oct 6, 2026". */
const dayText = (ms) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** The analytics copilot's yearly review falls due this many days from today. */
const REVIEW_DUE_IN_DAYS = 6;

function clock(now) {
	const d = new Date(now);
	const today = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
	return {
		today,
		day: (daysAgo) => new Date(today - daysAgo * DAY),
		at: (daysAgo, hour = 10, minute = 0) => new Date(Math.min(today - daysAgo * DAY + hour * HOUR + minute * 60_000, now)),
	};
}

const harm = (category, likelihood, severity, residual, notes = "") => ({ category, likelihood, severity, residual, notes });

/** What people judged, per system. Short and plain, as a busy reviewer writes. */
function specs(world, agentKey) {
	const app = (service) => `otel:${agentKey("northwind-prod", "production", service)}`;
	const appOf = (service) => world.applications.find((a) => a.service === service);
	return [
		{
			key: app("support-assistant"),
			name: "support-assistant",
			type: "application",
			app: appOf("support-assistant"),
			versions: [
				{ approvedDaysAgo: 330, reviewInDays: 365, supersededDaysAgo: 30 },
				{ approvedDaysAgo: 30, reviewInDays: 335 },
			],
			purpose: "Drafts first replies to customer support tickets for an agent to edit and send.",
			context: "Used by the Customer Support team in the ticketing tool. Customers never talk to it directly; every reply is sent by a person.",
			affectedGroups: ["customers", "employees"],
			affectedNotes: "Customers whose tickets it reads; support agents whose work it shapes.",
			harms: [
				harm("privacy", 3, 4, "medium", "Tickets carry names, emails and order details. Personal data is masked before it reaches the model."),
				harm("misinformation", 3, 3, "low", "A wrong refund or delivery promise. Agents edit every draft."),
				harm("discrimination", 2, 3, "low", "Tone could differ by customer language. Bias evaluations run on a sample."),
				harm("labour", 2, 2, "low", "Changes how support agents work; agreed with the team lead."),
			],
			mitigations: [
				{ kind: "guard", ref: "sensitive_data" },
				{ kind: "guard", ref: "prompt_injection" },
				{ kind: "control", ref: "iso_42001/A.7.4" },
				{ kind: "control", ref: "iso_42001/A.9.2" },
			],
			mitigationNotes: "Disclosure in the chat widget that replies are AI-assisted (EU AI Act Art. 50).",
			residualRisk: "medium",
			residualNotes: "Privacy stays medium until masking covers attachments.",
			oversight: "human_in_the_loop",
			oversightNotes: "An agent reads and edits every draft before it is sent.",
			societalImpact: "limited",
			societalNotes: "Internal productivity tool with customer-facing output; no decisions about people.",
			decision: "proceed_with_conditions",
			decisionNotes: "Mask attachments by the next review; keep the human send step.",
		},
		{
			key: app("contract-reviewer"),
			name: "contract-reviewer",
			type: "application",
			app: appOf("contract-reviewer"),
			versions: [{ approvedDaysAgo: 150, reviewInDays: 365, risk: true }, { submittedDaysAgo: 2 }],
			purpose: "Summarizes supplier contracts and flags unusual clauses for Legal.",
			context: "Legal uploads contracts; the summary is a starting point for a lawyer's review.",
			affectedGroups: ["business_partners", "employees"],
			affectedNotes: "Suppliers whose contracts it reads.",
			harms: [
				harm("intellectual_property", 3, 4, "high", "Contracts are confidential and some are under NDA; the vendor must not train on them."),
				harm("misinformation", 2, 4, "medium", "A missed clause could cost money. A lawyer reviews every contract."),
				harm("privacy", 2, 3, "low", "Signatories' names and addresses."),
			],
			mitigations: [
				{ kind: "guard", ref: "approved_models" },
				{ kind: "control", ref: "iso_42001/A.10.3" },
			],
			mitigationNotes: "Zero data retention agreed with the vendor; Opus limited to Legal.",
			residualRisk: "medium",
			residualNotes: "IP stays high until the vendor's no-training clause is in the master agreement.",
			oversight: "human_in_command",
			oversightNotes: "A lawyer decides what to act on.",
			societalImpact: "none",
			societalNotes: "",
			decision: "proceed_with_conditions",
			decisionNotes: "Only for contracts already shared with the vendor under the DPA.",
		},
		{
			key: app("sales-email-drafter"),
			name: "sales-email-drafter",
			type: "application",
			app: appOf("sales-email-drafter"),
			versions: [{ approvedDaysAgo: 200, reviewInDays: 365 }],
			purpose: "Drafts outbound sales emails from CRM notes.",
			context: "Account executives edit and send the drafts from their own mailbox.",
			affectedGroups: ["customers", "general_public"],
			affectedNotes: "Prospects who receive the emails.",
			harms: [harm("misinformation", 2, 2, "low", "Overstated product claims; drafts are edited."), harm("privacy", 2, 2, "low", "Prospect names from the CRM.")],
			mitigations: [{ kind: "guard", ref: "sensitive_data" }],
			mitigationNotes: "",
			residualRisk: "low",
			residualNotes: "",
			oversight: "human_in_the_loop",
			oversightNotes: "Every email is sent by a person.",
			societalImpact: "none",
			societalNotes: "",
			decision: "proceed",
			decisionNotes: "",
		},
		{
			key: app("analytics-copilot"),
			name: "analytics-copilot",
			// It calls run_sql and plot_chart (telemetry.js), so the inventory lists it as an agent.
			type: "agent",
			directTools: 2,
			app: appOf("analytics-copilot"),
			versions: [{ approvedDaysAgo: 365 - REVIEW_DUE_IN_DAYS, reviewInDays: 365 }],
			purpose: "Answers analysts' questions about sales and forecasting data in plain language.",
			context: "Data Science uses it on the warehouse's aggregated tables; no customer-level data.",
			affectedGroups: ["employees"],
			affectedNotes: "",
			harms: [harm("misinformation", 3, 3, "low", "A wrong figure in a forecast. Answers link the query they ran.")],
			mitigations: [{ kind: "control", ref: "iso_42001/A.6.2.4" }],
			mitigationNotes: "",
			residualRisk: "low",
			residualNotes: "",
			oversight: "human_on_the_loop",
			oversightNotes: "Analysts check the generated query.",
			societalImpact: "none",
			societalNotes: "",
			decision: "proceed",
			decisionNotes: "",
		},
		{
			key: app("internal-search"),
			name: "internal-search",
			type: "application",
			app: appOf("internal-search"),
			versions: [{ approvedDaysAgo: 180, reviewInDays: 365 }],
			purpose: "Searches the engineering handbook and answers questions with links.",
			context: "Internal only; indexes the handbook, not customer data.",
			affectedGroups: ["employees"],
			affectedNotes: "",
			harms: [harm("misinformation", 2, 2, "low", "Out-of-date answers; every answer links its source page.")],
			mitigations: [],
			mitigationNotes: "Index rebuilt nightly.",
			residualRisk: "low",
			residualNotes: "",
			oversight: "human_in_command",
			oversightNotes: "",
			societalImpact: "none",
			societalNotes: "",
			decision: "proceed",
			decisionNotes: "",
		},
		{
			key: app("invoice-extractor"),
			name: "invoice-extractor",
			type: "application",
			app: appOf("invoice-extractor"),
			versions: [{ approvedDaysAgo: 140, reviewInDays: 365 }],
			purpose: "Reads supplier invoices and fills the payables form.",
			context: "Finance checks every extracted invoice before payment.",
			affectedGroups: ["business_partners"],
			affectedNotes: "",
			harms: [harm("misinformation", 2, 3, "low", "A wrong amount; payments are approved by a person."), harm("privacy", 1, 2, "low", "Bank details on invoices.")],
			mitigations: [{ kind: "guard", ref: "sensitive_data" }],
			mitigationNotes: "",
			residualRisk: "low",
			residualNotes: "",
			oversight: "human_in_the_loop",
			oversightNotes: "Two-person approval for payments, unchanged.",
			societalImpact: "none",
			societalNotes: "",
			decision: "proceed",
			decisionNotes: "",
		},
		{
			key: "gateway:demo_agent_triage",
			name: "support-triage-bot",
			type: "agent",
			agent: { grants: 1, tools: 2, unusedTools: 1 },
			versions: [{ approvedDaysAgo: 160, reviewInDays: 365 }],
			purpose: "Labels and routes incoming support tickets.",
			context: "Reads the handbook through the gateway; cannot write anywhere.",
			affectedGroups: ["customers"],
			affectedNotes: "",
			harms: [harm("security", 2, 2, "low", "Read-only grant on the docs server.")],
			mitigations: [{ kind: "guard", ref: "agent_guard" }],
			mitigationNotes: "",
			residualRisk: "low",
			residualNotes: "",
			oversight: "human_on_the_loop",
			oversightNotes: "Support leads see the routing and can override it.",
			societalImpact: "none",
			societalNotes: "",
			decision: "proceed",
			decisionNotes: "",
		},
		{
			key: "gateway:demo_agent_release",
			name: "release-notes-writer",
			type: "agent",
			agent: { grants: 1, tools: 2, unusedTools: 0 },
			versions: [{ approvedDaysAgo: 135, reviewInDays: 365 }],
			purpose: "Drafts release notes from merged pull requests.",
			context: "Reads pull requests only; an engineer publishes the notes.",
			affectedGroups: ["employees"],
			affectedNotes: "",
			harms: [harm("intellectual_property", 1, 2, "low", "Reads private repositories; output stays internal until published.")],
			mitigations: [{ kind: "guard", ref: "agent_guard" }],
			mitigationNotes: "",
			residualRisk: "low",
			residualNotes: "",
			oversight: "human_in_the_loop",
			oversightNotes: "",
			societalImpact: "none",
			societalNotes: "",
			decision: "proceed",
			decisionNotes: "",
		},
		{
			key: "gateway:demo_agent_analyst",
			name: "orders-analyst",
			type: "agent",
			agent: { grants: 1, tools: 2, unusedTools: 0 },
			versions: [{ approvedDaysAgo: 128, reviewInDays: 185 }],
			purpose: "Answers questions about order trends from the orders database.",
			context: "Read replica only; production writes are blocked by a sequence policy.",
			affectedGroups: ["employees", "customers"],
			affectedNotes: "Order rows include customer ids, not names.",
			harms: [harm("security", 3, 4, "medium", "Database access; the execute tool is not granted."), harm("privacy", 2, 3, "low", "Customer ids in order rows.")],
			mitigations: [
				{ kind: "guard", ref: "agent_guard" },
				{ kind: "control", ref: "iso_42001/A.9.4" },
			],
			mitigationNotes: "Sequence policy blocks any write to production.",
			residualRisk: "medium",
			residualNotes: "Reassess every six months while it has database access.",
			oversight: "human_on_the_loop",
			oversightNotes: "",
			societalImpact: "none",
			societalNotes: "",
			decision: "proceed_with_conditions",
			decisionNotes: "Read replica only.",
		},
	];
}

/** The facts as the app's pre-fill builds them (impact/facts.ts): counts by team and ids, never names. */
function factsFor(world, spec, takenAt, periodDays) {
	const usersIn = (dept) => world.people.filter((p) => p.department === dept).length;
	const MIN_TEAM_SIZE = 3;
	let usage;
	let models = [];
	let vendors = [];
	if (spec.app) {
		const users = usersIn(spec.app.department);
		const team = users >= MIN_TEAM_SIZE ? spec.app.department : "other";
		usage = { active: true, users, usersByTeam: [{ team, users }], usersWithoutTeam: 0, teamsKnown: true, machines: 0, requests: spec.app.perDay * periodDays, responses: 0, calls: 0, tokens: 0, seconds: 0 };
		models = spec.app.models.map(([m]) => ({ key: `model:${m}`, name: m, status: "approved" }));
		vendors = Array.from(new Set(spec.app.models.map(([m]) => world.models[m].provider))).map((v) => ({ key: `vendor:${v}`, name: v, status: "approved" }));
	} else {
		usage = { active: true, users: 0, usersByTeam: [], usersWithoutTeam: 0, teamsKnown: true, machines: 0, requests: 0, responses: 0, calls: 40 * periodDays, tokens: 0, seconds: 0 };
	}
	const from = takenAt.getTime() - periodDays * DAY;
	usage.firstSeen = new Date(from).toISOString();
	usage.lastSeen = takenAt.toISOString();
	const isSupport = spec.name === "support-assistant";
	const evaluated = ["support-assistant", "contract-reviewer", "sales-email-drafter", "analytics-copilot"].includes(spec.name);
	const evalRuns = spec.app ? Math.round(spec.app.perDay * periodDays * 0.04) : 0;
	const fact = (id, source, href, data) => ({ id, source, href, available: true, data });
	const page = `/compliance/ai-inventory/asset?key=${encodeURIComponent(spec.key)}`;
	return {
		computedAt: takenAt.toISOString(),
		period: { days: periodDays, from: dayKey(from), to: dayKey(takenAt.getTime()) },
		asset: { key: spec.key, type: spec.type, name: spec.name, vendor: vendors[0]?.name ?? "", found: true },
		unavailable: [],
		facts: [
			fact("usage", "inventory", page, usage),
			fact("data_protection", "data_protection", "/compliance/data-protection", isSupport ? { events: 18, blocked: 0, masked: 17, warned: 1, sentAnyway: 0, kinds: [{ kind: "email", events: 14 }, { kind: "phone-us", events: 6 }] } : { events: 0, blocked: 0, masked: 0, warned: 0, sentAnyway: 0, kinds: [] }),
			fact("prompt_injection", "prompt_injection", "/compliance/prompt-injection", isSupport ? { detections: 2, blocked: 2, warned: 0, notEnforceable: 0 } : { detections: 0, blocked: 0, warned: 0, notEnforceable: 0 }),
			fact("models", "inventory", page, { models, vendors }),
			fact(
				"agent_access",
				"agent_access",
				"/agent-access",
				spec.agent
					? { applicable: true, grants: spec.agent.grants, resources: 1, tools: spec.agent.tools, calls: usage.calls, unusedGrants: 0, unusedTools: spec.agent.unusedTools, broadGrants: 0, idle: false }
					: spec.directTools
						? { applicable: true, grants: 0, resources: 0, tools: spec.directTools, calls: 0, unusedGrants: 0, unusedTools: 0, broadGrants: 0, idle: false, direct: true }
						: { applicable: false, grants: 0, resources: 0, tools: 0, calls: 0, unusedGrants: 0, unusedTools: 0, broadGrants: 0, idle: false }
			),
			fact(
				"evaluations",
				"evaluations",
				"/evaluations",
				evaluated
					? { applicable: true, runs: evalRuns * 3, flagged: Math.max(1, Math.round(evalRuns * 0.07)), byType: [{ evaluation: "Hallucination", runs: evalRuns, flagged: Math.max(1, Math.round(evalRuns * 0.05)) }, { evaluation: "Bias", runs: evalRuns, flagged: Math.round(evalRuns * 0.01) }, { evaluation: "Toxicity", runs: evalRuns, flagged: Math.round(evalRuns * 0.01) }] }
					: { applicable: !!spec.app, runs: 0, flagged: 0, byType: [] }
			),
			fact("risks", "risk_register", "/compliance/risk-register", { risks: [], findings: [] }),
			fact("decision", "inventory", page, { status: "approved", approval: "approved", riskRating: spec.residualRisk, hasOwner: true, reviewedAt: takenAt.toISOString(), decidedAt: null, decisionExpiresAt: null, hasConditions: false }),
		],
	};
}

/**
 * @param world  buildWorld()
 * @param ids    the demo ids
 * @param now    ms
 * @param agentKey  telemetry.js agentKey, so keys match what the inventory finds
 * @param lead   the department lead, as postgres.js picks owners
 */
function buildImpactAssessments(world, ids, now, agentKey, lead) {
	const c = clock(now);
	const cfg = ids.databaseConfigId;
	const assessments = [];
	const events = [];
	const risks = [];
	const alerts = [];
	const audit = [];
	const PERIOD = 30;
	// Who wrote and who approved: the demo's Compliance officers (colleagues.js), never the same person.
	const officers = complianceOfficers(world);
	const author = colleagueId(officers.author);
	const approver = colleagueId(officers.lead);

	for (const spec of specs(world, agentKey)) {
		let previousApproved = null;
		spec.versions.forEach((v, i) => {
			const version = i + 1;
			const id = stableId(world.seed, `impact:${spec.key}:${version}`);
			const approved = v.approvedDaysAgo !== undefined;
			const startedDaysAgo = approved ? v.approvedDaysAgo + 9 : v.submittedDaysAgo + 6;
			const submittedDaysAgo = approved ? v.approvedDaysAgo + 3 : v.submittedDaysAgo;
			const startedAt = c.at(startedDaysAgo, 9, 30);
			const submittedAt = c.at(submittedDaysAgo, 15, 10);
			const approvedAt = approved ? c.at(v.approvedDaysAgo, 11, 40) : null;
			const nextReviewDate = approved ? new Date(c.day(v.approvedDaysAgo).getTime() + v.reviewInDays * DAY) : null;
			const superseded = v.supersededDaysAgo !== undefined;
			const factsAt = c.at(startedDaysAgo, 9, 31);
			const status = superseded ? "superseded" : approved ? "approved" : "in_review";
			// The version being reviewed now carries a new judgement: the IP harm came down once the no-training clause was signed.
			const harms = !approved && spec.name === "contract-reviewer" ? spec.harms.map((h) => (h.category === "intellectual_property" ? { ...h, residual: "medium", notes: "No-training clause signed into the master agreement." } : h)) : spec.harms;
			const riskIds = [];
			if (v.risk) {
				for (const h of spec.harms.filter((x) => x.residual === "high")) {
					const riskId = `demo_risk_impact_${spec.name}_${h.category}`;
					riskIds.push(riskId);
					risks.push({
						id: riskId,
						createdAt: approvedAt,
						databaseConfigId: cfg,
						// As impact/records.ts words it (IMPACT_RISK_TITLE / _DESCRIPTION).
						title: `Intellectual property harm from ${spec.name}`,
						description: `Opened when impact assessment v${version} was approved: the residual risk of intellectual property harm was judged high. Likelihood and impact are the assessment's.`,
						category: "compliance",
						likelihood: h.likelihood,
						impact: h.severity,
						status: "treating",
						treatment: "mitigate",
						treatmentPlan: "No-training clause in the vendor's master agreement.",
						owner: lead("Legal").displayName,
						reviewDate: nextReviewDate,
						assetKeys: [spec.key],
						source: "manual",
						closedAt: null,
					});
				}
			}
			const row = {
				id,
				databaseConfigId: cfg,
				assetKey: spec.key,
				assetName: spec.name,
				assetType: spec.type,
				version,
				status,
				periodDays: PERIOD,
				facts: factsFor(world, { ...spec, residualRisk: previousApproved?.residualRisk ?? spec.residualRisk }, factsAt, PERIOD),
				factsAt,
				factsFrozenAt: approvedAt,
				purpose: spec.purpose,
				context: spec.context,
				affectedGroups: spec.affectedGroups,
				affectedNotes: spec.affectedNotes,
				harms,
				mitigations: spec.mitigations,
				mitigationNotes: spec.mitigationNotes,
				residualRisk: spec.residualRisk,
				residualNotes: spec.residualNotes,
				oversight: spec.oversight,
				oversightNotes: spec.oversightNotes,
				societalImpact: spec.societalImpact,
				societalNotes: spec.societalNotes,
				decision: spec.decision,
				decisionNotes: spec.decisionNotes,
				createdByUserId: author,
				updatedByUserId: approved ? approver : author,
				submittedByUserId: author,
				submittedAt,
				approvedByUserId: approved ? approver : null,
				approvedAt,
				nextReviewDate,
				supersededAt: superseded ? c.at(v.supersededDaysAgo, 11, 40) : null,
				supersededById: superseded ? stableId(world.seed, `impact:${spec.key}:${version + 1}`) : null,
				riskIds,
				overdueAlertedFor: null,
				createdAt: startedAt,
				updatedAt: superseded ? c.at(v.supersededDaysAgo, 11, 40) : approvedAt ?? submittedAt,
			};
			// Steps name who took them; a supersession is the system's, when the next version was approved.
			const event = (n, action, fromStatus, toStatus, changed, at) =>
				events.push({ id: stableId(world.seed, `impact:${spec.key}:${version}:${n}`), assessmentId: id, databaseConfigId: cfg, action, fromStatus, toStatus, changed, actorUserId: action === "supersede" ? null : action === "approve" ? approver : author, createdAt: at });
			event(0, "create", null, "draft", version > 1 ? ["carriedFrom"] : [], startedAt);
			event(1, "update", "draft", "draft", ["purpose", "affectedGroups", "harms", "mitigations", "residualRisk", "oversight", "societalImpact", "decision"], c.at(startedDaysAgo - 1, 14, 0));
			event(2, "submit", "draft", "in_review", ["submittedAt"], submittedAt);
			if (approved) event(3, "approve", "in_review", "approved", ["approvedAt", "nextReviewDate", "factsFrozenAt"], approvedAt);
			if (superseded) event(4, "supersede", "approved", "superseded", ["supersededById"], row.supersededAt);
			// The overdue alert has been raised for this review date, as the daily job would have (impact/overdue.ts).
			// None is overdue in the demo today; kept so a spec that is would be seeded consistently.
			if (status === "approved" && nextReviewDate.getTime() < c.today) {
				const due = dayKey(nextReviewDate.getTime());
				row.overdueAlertedFor = nextReviewDate;
				const firedAt = c.at(Math.round((c.today - nextReviewDate.getTime()) / DAY) - 1, 0, 36);
				alerts.push({
					id: stableId(world.seed, `alert:impact-overdue:${id}`),
					organisationId: ids.organisationId,
					projectId: ids.projectId,
					databaseConfigId: cfg,
					kind: "impact_assessment.overdue",
					severity: "warning",
					// As impact/overdue.ts words it (IMPACT_ALERT_OVERDUE_TITLE / _BODY).
					title: `Impact assessment of ${spec.name} overdue for review (${spec.type === "agent" ? "Agent" : "AI application"})`,
					body: `Version ${version} of the assessment was due for review on ${dayText(nextReviewDate.getTime())}. Start a new version to reassess the system.`,
					link: `/compliance/impact-assessments?assessment=${id}`,
					dedupeKey: `impact:overdue:${id}:${due}`,
					openKey: `impact:overdue:${id}:${due}`,
					attributes: { assetType: spec.type, version, nextReviewDate: due },
					status: "firing",
					occurrences: 1,
					firedAt,
					lastSeenAt: firedAt,
					resolvedAt: null,
					acknowledgedAt: null,
					acknowledgedByEmail: null,
				});
			}
			// Approvals and submissions in the audit log, without text, as the routes record them.
			if (approved && v.approvedDaysAgo <= 60) {
				audit.push({
					id: stableId(world.seed, `audit:impact:${id}:approve`),
					organisationId: ids.organisationId,
					databaseConfigId: cfg,
					category: "change",
					action: "impact_assessments.approve",
					outcome: "success",
					actorType: "user",
					actorEmail: lead("Legal").email,
					targetType: "impact_assessment",
					targetId: id,
					metadata: { tenantId: cfg, assetKey: spec.key, version, status: "approved", previousStatus: "in_review", residualRisk: spec.residualRisk, decision: spec.decision, nextReviewDate: dayKey(nextReviewDate.getTime()), inventoryRiskRating: spec.residualRisk },
					createdAt: approvedAt,
				});
			}
			if (!approved) {
				audit.push({
					id: stableId(world.seed, `audit:impact:${id}:submit`),
					organisationId: ids.organisationId,
					databaseConfigId: cfg,
					category: "change",
					action: "impact_assessments.submit",
					outcome: "success",
					actorType: "user",
					actorEmail: officers.author.email,
					targetType: "impact_assessment",
					targetId: id,
					metadata: { tenantId: cfg, assetKey: spec.key, version, status: "in_review", previousStatus: "draft", changed: "submittedAt" },
					createdAt: submittedAt,
				});
			}
			assessments.push(row);
			if (approved) previousApproved = row;
		});
	}
	return { assessments, events, risks, alerts, audit };
}

module.exports = { buildImpactAssessments, REVIEW_DUE_IN_DAYS };
