// SHIELD: the demo's oversight records — security cases, AI vendor due
// diligence, model testing and the inbound agent decision log — so /cases,
// /compliance/vendors, /compliance/model-testing and the inbound view of
// /agent-authorization read as a customer's would rather than empty.
//
// Synthetic like the rest of the demo: Northwind people and colleagues, firms
// and operators with made-up names on reserved .example domains, and no
// content anywhere (case evidence holds ids and facts, never a prompt; the
// inbound log holds pairwise ids, never a person). Deterministic for a seed
// and time, except the sealed case subjects, which use a fresh IV each run as
// the app's own sealing does.

const { createHash, createHmac } = require("node:crypto");
const { createRng } = require("./random");
const { demoColleagues, complianceOfficers } = require("./colleagues");
const { sealSecret } = require("../../../prisma/encrypted-value");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** A calendar day (a @db.Date column) `days` from now: negative is in the past. */
const dayAt = (now, days) => {
	const d = new Date(now + days * DAY);
	return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};
const dayText = (date) => date.toISOString().slice(0, 10);

function colleagueFor(world, dept, n = 0) {
	const people = world.people.filter((p) => p.department === dept);
	const person = people[Math.min(n, people.length - 1)];
	return demoColleagues(world).find((c) => c.person.index === person.index) || null;
}

// ------------------------------------------------------------------ cases

/** As lib/platform/cases/subjects.ts keys a subject: per environment, by the deployment's secret. */
function subjectHash(env, tenantId, type, value) {
	const secret = env.SHIELD360_VAULT_ENCRYPTION_KEY || env.NEXTAUTH_SECRET || env.CRON_JOB_SECRET || "shield360-cases";
	return createHmac("sha256", secret).update(`${tenantId}\u0001${type}\u0001${value.trim().toLowerCase()}`).digest("hex").slice(0, 32);
}

/** The name sealed as the app seals it; null without a key (never stored in the clear). */
function sealName(env, name) {
	const sealed = sealSecret(name, env);
	return sealed && sealed !== name ? sealed : null;
}

const GUARD_OUTCOME = { block: "blocked", redact: "masked", warn: "warned" };

/** Evidence facts for a feed row, as records.ts factsOfFeedRow keeps them: categories and outcomes, never content. */
function guardEvidence(row) {
	return {
		kind: "data_protection",
		ref: `guard:${row.event_id}`,
		occurredAt: new Date(row.occurred_at),
		facts: {
			category: row.guard_name === "approved-models" ? "unapproved_model" : "sensitive_data",
			outcome: GUARD_OUTCOME[row.action] || "warned",
			channel: row.source === "extension" ? "browser_extension" : row.source === "proxy" ? "ai_proxy" : "coding_agent",
			...(row.tool ? { tool: row.tool } : {}),
			...(row.kinds ? { kinds: String(row.kinds).split(",").slice(0, 10) } : {}),
		},
		person: row.user_name,
	};
}

function sequenceEvidence(row) {
	return {
		kind: "violation",
		ref: `sequence:${row.event_id}`,
		occurredAt: new Date(row.occurred_at),
		facts: { category: "sequence", outcome: row.action === "warn" ? "warned" : "blocked", channel: "coding_agent", ...(row.policy_name ? { policyName: row.policy_name } : {}) },
		person: row.user_name,
	};
}

function injectionEvidence(row) {
	return {
		kind: "violation",
		ref: `injection:${row.event_id}`,
		occurredAt: new Date(row.occurred_at),
		facts: { category: "prompt_injection", outcome: row.action === "block" ? "blocked" : "warned", channel: "coding_agent", ...(row.rules ? { rule: row.rules } : {}) },
		person: row.user_name,
	};
}

/**
 * Five cases in the states a security team works them: new, investigating
 * (one past its SLA), escalated to a corrective action, and resolved. Each
 * is linked to the demo's own telemetry (guard decisions, sequence
 * violations, injection attempts) or the analyst's investigation finding,
 * assigned to a demo colleague, and about one pseudonymised person.
 */
function buildCases(world, ids, now, { telemetry = null, findings = [], complianceFindings = [], env = process.env } = {}) {
	const cfg = ids.databaseConfigId;
	const rng = createRng(`${world.seed}:cases`);
	const { lead, author } = complianceOfficers(world);
	const legalLead = colleagueFor(world, "Legal", 0);
	const legalAuthor = colleagueFor(world, "Legal", 1);
	const engineer = colleagueFor(world, "Engineering", 2);
	const recent = (rows, pred) => (rows || []).filter(pred).sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at));
	const guard = telemetry ? telemetry.shield360_guard_events : [];
	const keys = recent(guard, (r) => r.action === "block" && /aws|api_key|credential|private_key|secret/.test(String(r.kinds)));
	const pii = recent(guard, (r) => r.action === "redact" && r.source === "extension" && /email|phone|customer|name/.test(String(r.kinds)));
	const unapproved = recent(guard, (r) => r.guard_name === "approved-models");
	const sequence = recent(telemetry ? telemetry.shield360_policy_violations : [], () => true);
	const injection = recent(telemetry ? telemetry.shield360_injection_events : [], (r) => r.action === "block");
	const story = findings.find((f) => f.kind === "investigation");
	const openFinding = complianceFindings.find((f) => f.status !== "closed" && f.status !== "verified") || complianceFindings[0];

	// The same person's evidence, so a case is about one subject.
	const samePerson = (rows, n) => {
		const first = rows[0];
		return first ? rows.filter((r) => r.user_name === first.user_name).slice(0, n) : [];
	};
	const specs = [
		{
			key: "keys",
			title: "Repeated attempts to send cloud credentials to ChatGPT",
			description: "Several blocked attempts from one laptop in two days. The key was rotated; checking whether it was used anywhere else.",
			severity: "critical",
			status: "escalated",
			assignee: legalLead,
			openedDaysAgo: 3,
			evidence: [...samePerson(keys, 4).map(guardEvidence), ...(story ? [{ kind: "story", ref: story.id, occurredAt: story.createdAt, facts: { severity: story.severity, rule: story.kind }, person: null }] : [])],
			finding: openFinding ? openFinding.id : null,
			// Escalated to a corrective action with its own due date, as the team set it.
			slaDays: 10,
			resolution: "",
		},
		{
			key: "injection",
			title: "Prompt injection reaching a coding agent from fetched web pages",
			description: "Injection attempts blocked in one engineer's sessions; tracing which pages carried them.",
			severity: "high",
			status: "investigating",
			assignee: engineer,
			openedDaysAgo: 4,
			// Past due: high cases have three days.
			evidence: samePerson(injection, 3).map(injectionEvidence),
			resolution: "",
		},
		{
			key: "sequence",
			title: "Coding agent tried to write to the production orders database",
			description: "A sequence policy stopped the write before it ran.",
			severity: "high",
			status: "resolved",
			assignee: engineer,
			openedDaysAgo: 12,
			closedDaysAgo: 9,
			evidence: samePerson(sequence, 2).map(sequenceEvidence),
			resolution: "Agent's database grant narrowed to the read replica; the sequence policy stays in block mode.",
		},
		{
			key: "pii",
			title: "Customer contact details pasted into a consumer chatbot",
			description: "Masked by the browser extension before reaching the model. Coaching the person and checking whether a ticket workflow prompts it.",
			severity: "medium",
			status: "investigating",
			assignee: legalAuthor,
			openedDaysAgo: 2,
			evidence: samePerson(pii, 3).map(guardEvidence),
			resolution: "",
		},
		{
			key: "unapproved",
			title: "Unapproved model reached through an AI proxy route",
			description: "",
			severity: "medium",
			status: "new",
			assignee: null,
			openedDaysAgo: 0.3,
			evidence: samePerson(unapproved, 2).map(guardEvidence),
			resolution: "",
		},
	];
	const SLA_HOURS = { critical: 24, high: 72, medium: 7 * 24, low: 14 * 24 };
	// SHIELD: ids shaped like the app's own (cuid: lower-case letters and digits),
	// so the case routes' id check (lib/platform/cases/types.ts isRecordId) accepts them.
	const recordId = (key) => `c${createHash("sha256").update(`${cfg}:${key}`).digest("hex").slice(0, 24)}`;
	const cases = [];
	const evidence = [];
	const events = [];
	specs.forEach((spec, i) => {
		const id = recordId(`case:${i + 1}`);
		const createdAt = new Date(now - Math.round(spec.openedDaysAgo * DAY) - rng.int(0, 90) * 60 * 1000);
		const slaDueAt = new Date(createdAt.getTime() + (spec.slaDays ? spec.slaDays * DAY : SLA_HOURS[spec.severity] * HOUR));
		const subjectOf = spec.evidence.find((e) => e.person);
		const subject = subjectOf ? { subjectType: "person", subjectHash: subjectHash(env, cfg, "person", subjectOf.person), subjectSealed: sealName(env, subjectOf.person) } : { subjectType: null, subjectHash: null, subjectSealed: null };
		const closed = spec.status === "resolved";
		const closedAt = closed ? new Date(now - spec.closedDaysAgo * DAY) : null;
		const breached = !closed && slaDueAt.getTime() < now;
		const source = spec.evidence[0] ? (spec.evidence[0].kind === "data_protection" ? "data_protection" : spec.evidence[0].kind === "story" ? "story" : "violation") : "manual";
		cases.push({
			id,
			databaseConfigId: cfg,
			title: spec.title,
			description: spec.description,
			severity: spec.severity,
			status: spec.status,
			dismissReason: null,
			resolution: spec.resolution,
			source,
			assigneeUserId: spec.assignee ? spec.assignee.id : null,
			slaDueAt,
			// The hourly SLA job already raised its alert for the overdue one.
			slaBreachAlertedAt: breached ? new Date(slaDueAt.getTime() + 20 * 60 * 1000) : null,
			...subject,
			riskScore: { critical: 90, high: 70, medium: 40, low: 20 }[spec.severity] + Math.min(spec.evidence.length, 5),
			detectionRuleId: null,
			templateKey: null,
			autoKey: null,
			findingId: spec.finding || null,
			createdByUserId: legalLead ? legalLead.id : ids.userId,
			updatedByUserId: spec.assignee ? spec.assignee.id : null,
			createdAt,
			updatedAt: closedAt || new Date(Math.min(now, createdAt.getTime() + 6 * HOUR)),
			closedAt,
		});
		spec.evidence.forEach((e, j) => {
			evidence.push({ id: recordId(`case:${i + 1}:evidence:${j + 1}`), caseId: id, databaseConfigId: cfg, kind: e.kind, ref: e.ref, occurredAt: e.occurredAt, facts: e.facts, addedByUserId: legalLead ? legalLead.id : null, createdAt });
		});
		const step = (n, action, at, extra = {}) => events.push({ id: recordId(`case:${i + 1}:step:${n}`), caseId: id, databaseConfigId: cfg, action, fromStatus: null, toStatus: null, changed: [], body: "", actorUserId: legalLead ? legalLead.id : null, createdAt: new Date(Math.min(at, now)), ...extra });
		let n = 0;
		step(++n, "create", createdAt.getTime(), { toStatus: "new" });
		if (spec.assignee) step(++n, "assign", createdAt.getTime() + 20 * 60 * 1000, { changed: ["assigneeUserId"] });
		if (spec.status !== "new") step(++n, "start", createdAt.getTime() + 2 * HOUR, { fromStatus: "new", toStatus: "investigating", actorUserId: spec.assignee ? spec.assignee.id : null });
		if (spec.key === "injection") step(++n, "comment", createdAt.getTime() + 5 * HOUR, { body: "Two of the pages were vendor docs mirrored on a forum. Waiting on the proxy logs for the third.", actorUserId: spec.assignee.id });
		if (breached) step(++n, "sla_breach", slaDueAt.getTime() + 20 * 60 * 1000, { fromStatus: spec.status, toStatus: spec.status, actorUserId: null });
		if (spec.status === "escalated") {
			step(++n, "escalate", createdAt.getTime() + 26 * HOUR, { fromStatus: "investigating", toStatus: "escalated", actorUserId: lead && legalLead ? legalLead.id : null });
			if (spec.finding) step(++n, "finding", createdAt.getTime() + 26 * HOUR + 60 * 1000, { changed: ["findingId"] });
		}
		if (closed) step(++n, "resolve", closedAt.getTime(), { fromStatus: "investigating", toStatus: "resolved", actorUserId: spec.assignee.id });
	});
	void author;
	return { cases, evidence, events };
}

// ---------------------------------------------------------------- vendors

/**
 * The vendor procurement standard, approved, and the due diligence recorded
 * for the AI vendors the inventory sees: most current, two with something
 * lapsing soon, one missing, the rejected tool's vendor offboarded and local
 * models exempt.
 */
function buildVendors(world, ids, now, { appKey }) {
	const cfg = ids.databaseConfigId;
	const legalLead = colleagueFor(world, "Legal", 0);
	const legalAuthor = colleagueFor(world, "Legal", 1);
	const lead = (dept) => world.people.find((p) => p.department === dept).displayName;
	const standard = {
		id: "demo_vendor_standard_1",
		organisationId: ids.organisationId,
		version: 1,
		status: "approved",
		requirements: ["questionnaire", "assurance_report", "model_documentation", "risk_rated", "review_current", "contract_current", "audit_rights", "data_use_restrictions"],
		materialOnly: false,
		questionnaireMaxAgeMonths: 12,
		expiringWithinDays: 60,
		summary: "Every AI vendor completes the security and AI questionnaire yearly, holds a current SOC 2 Type II or ISO 27001 report, documents its models, and contractually limits use of Northwind data. Reviewed yearly; high-risk vendors every six months.",
		documentName: "AI Vendor Procurement Standard v1",
		documentLocation: "Policies › Procurement › AI vendors",
		effectiveDate: dayAt(now, -150),
		draftedByUserId: legalAuthor ? legalAuthor.id : null,
		approvedByUserId: legalLead ? legalLead.id : null,
		approvedAt: new Date(now - 152 * DAY),
		createdAt: new Date(now - 160 * DAY),
	};

	const models = (vendor) => Object.entries(world.models).filter(([, m]) => m.provider === vendor).map(([name]) => `model:${name}`);
	const appsOn = (vendor) => world.applications.filter((a) => a.models.some(([m]) => world.models[m] && world.models[m].provider === vendor)).map((a) => appKey(a.service));
	// [key, name, risk, reason, services, owner dept, systems, state, cadence months, material]
	const specs = [
		["openai", "OpenAI", "medium", "Processes customer support and sales text; zero data retention on the API.", "API (GPT-4o, GPT-4.1, embeddings) and ChatGPT Team", "Engineering", [...models("openai"), ...appsOn("openai"), "tool:chatgpt"], "current", 12, true],
		["anthropic", "Anthropic", "medium", "Reviews contracts and powers the coding agents; no training on API data.", "API (Claude Sonnet, Haiku, Opus) and Claude Team", "Legal", [...models("anthropic"), ...appsOn("anthropic"), "tool:claudecode"], "current", 12, true],
		["google", "Google", "low", "Invoice extraction under the Workspace and Cloud agreements.", "Gemini API and Workspace", "Finance", [...models("google"), ...appsOn("google"), "tool:gemini"], "current", 12, true],
		["github", "GitHub", "low", "Code completion on Northwind repositories; enterprise agreement.", "Copilot Business", "Engineering", ["tool:copilot"], "current", 12, false],
		["cursor", "Cursor", "low", "Coding assistant with privacy mode enforced.", "Cursor Business", "Engineering", ["tool:cursor"], "current", 12, false],
		["aws", "Amazon Web Services", "low", "Bedrock under the AWS enterprise agreement.", "Bedrock", "Engineering", [], "current", 12, true],
		["microsoft", "Microsoft", "low", "Microsoft 365 Copilot inside the existing tenant boundary.", "Microsoft 365 Copilot", "Finance", [], "current", 12, true],
		["grammarly", "Grammarly", "low", "Writing assistant; enterprise plan with data controls.", "Grammarly Business", "Marketing", ["tool:grammarlydesktop"], "current", 12, false],
		["perplexity", "Perplexity", "medium", "Marketing research pilot; no customer data allowed.", "Perplexity Pro (pilot)", "Marketing", ["tool:perplexity"], "questionnaire_expiring", 12, false],
		["granola", "Granola", "medium", "Meeting notes on Sales calls; recordings stay with the vendor.", "Granola for teams (two seats)", "Sales", ["tool:granola"], "report_expiring", 6, false],
		["mistral", "Mistral AI", "medium", "Consumer chat used by a few people; no agreement yet.", "Le Chat", "Product", ["tool:lechat"], "missing", 12, false],
		["vercel", "Vercel", "high", "v0 rejected: code uploaded to an unvetted service.", "v0", "Product", ["tool:v0"], "offboarded", 12, false],
		["local", "Local models (on device)", "low", "Models run on the laptop; nothing is sent to a vendor.", "Ollama", "Data Science", ["tool:ollama"], "exempt", 12, false],
	];
	const vendors = specs.map(([key, name, riskRating, riskReason, services, dept, systems, state, cadence, material], i) => {
		const full = state === "current" || state.endsWith("_expiring");
		const reviewed = dayAt(now, -(20 + ((i * 17) % 120)));
		const nextReview = new Date(Date.UTC(reviewed.getUTCFullYear(), reviewed.getUTCMonth() + cadence, reviewed.getUTCDate()));
		const questionnaireDate = state === "questionnaire_expiring" ? dayAt(now, -340) : dayAt(now, -(40 + ((i * 23) % 200)));
		const periodEnd = dayAt(now, -(30 + ((i * 11) % 90)));
		const report = state === "report_expiring"
			? { type: "soc2_type2", periodStart: dayText(dayAt(now, -400)), periodEnd: dayText(dayAt(now, -320)), expiresAt: dayText(dayAt(now, 35)) }
			: { type: i % 3 === 2 ? "iso27001" : "soc2_type2", periodStart: dayText(dayAt(now, -395 + (i % 5) * 10)), periodEnd: dayText(periodEnd), expiresAt: null };
		const uniqueSystems = Array.from(new Set(systems));
		return {
			id: `demo_vendor_${key}`,
			databaseConfigId: cfg,
			vendorKey: `vendor:${key}`,
			name,
			origin: key === "microsoft" || key === "aws" ? "manual" : "inventory",
			category: "ai_provider",
			professionalService: "",
			material,
			status: state === "offboarded" ? "offboarded" : state === "exempt" ? "exempt" : "active",
			statusReason: state === "offboarded" ? "Tool rejected by the AI review; access blocked in the browser." : state === "exempt" ? "Runs only on the device: no data leaves it." : "",
			services,
			relationshipOwner: lead(dept),
			assetKeys: uniqueSystems,
			systems: uniqueSystems.map((assetKey) => ({ assetKey, role: assetKey.startsWith("otel:") ? "supplies" : "operates", purchased: true, builtForCompany: false, modifiable: false })),
			contractStart: full ? dayAt(now, -(200 + i * 15)) : null,
			contractEnd: full ? dayAt(now, 165 + i * 20) : null,
			renewalDate: full ? dayAt(now, 135 + i * 20) : null,
			autoRenews: full && i % 2 === 0,
			auditRights: full ? true : null,
			regulatoryCooperation: full ? true : null,
			dataUseRestrictions: full ? true : state === "missing" ? false : null,
			modelChangeNotice: full ? i % 3 !== 1 : null,
			subcontractorsDisclosed: full ? true : null,
			subcontractors: full && material ? "Cloud hosting sub-processors listed in the DPA." : "",
			questionnaireDate: full ? questionnaireDate : null,
			questionnaireResult: full ? (state === "report_expiring" ? "conditional" : "satisfactory") : null,
			assuranceReports: full ? [report] : [],
			modelDocsReceivedAt: full ? dayAt(now, -(60 + i * 5)) : null,
			validationEvidenceAt: full && material ? dayAt(now, -(70 + i * 5)) : null,
			insuranceCoverage: full && material ? "Cyber and technology E&O" : "",
			insuranceExpiresAt: full && material ? dayAt(now, 220 + i * 9) : null,
			riskRating,
			riskReason,
			reviewCadenceMonths: cadence,
			lastReviewedAt: state === "missing" || state === "offboarded" || state === "exempt" ? null : reviewed,
			nextReviewAt: state === "missing" || state === "offboarded" || state === "exempt" ? null : nextReview,
			findingIds: [],
			documents: full
				? [
						{ kind: "contract", name: `${name} order form and DPA`, location: "Contracts › AI vendors", date: dayText(dayAt(now, -(200 + i * 15))) },
						{ kind: "questionnaire", name: "Security and AI questionnaire", location: "Procurement › Questionnaires", date: dayText(questionnaireDate) },
						{ kind: "assurance_report", name: report.type === "iso27001" ? "ISO/IEC 27001 certificate" : "SOC 2 Type II report", location: "Procurement › Assurance reports", date: report.periodEnd },
					]
				: [],
			reviewAlertedFor: null,
			expiryAlertedFor: null,
			createdByUserId: legalAuthor ? legalAuthor.id : ids.userId,
			updatedByUserId: legalLead ? legalLead.id : null,
			createdAt: new Date(now - (180 - i) * DAY),
		};
	});
	return { standard, vendors };
}

// ----------------------------------------------------------- model testing

/**
 * Validations of the LLM applications: an independent external validation
 * of the customer-facing assistant, internal ones signed off by a second
 * person, one revalidation overdue, an open material change, one in review,
 * and drift measurements, one of which asks for action.
 */
function buildModelTesting(world, ids, now, { appKey }) {
	const cfg = ids.databaseConfigId;
	const legalLead = colleagueFor(world, "Legal", 0);
	const legalAuthor = colleagueFor(world, "Legal", 1);
	const dataScientist = colleagueFor(world, "Data Science", 1);
	const by = (c) => (c ? c.id : ids.userId);
	const name = (service) => service;
	const V = (n, service, daysAgo, kind, method, performedBy, independent, scope, methodology, results, decision, decisionNotes, status, material = false, materialNotes = "") => ({
		id: `demo_validation_${n}`,
		databaseConfigId: cfg,
		assetKey: appKey(service),
		assetName: name(service),
		validatedOn: dayAt(now, -daysAgo),
		kind,
		method,
		performedBy,
		independent,
		scope,
		scopeOther: "",
		methodology,
		results,
		materialDifferences: material,
		materialDifferencesNotes: materialNotes,
		decision,
		decisionNotes,
		findingIds: [],
		attachments: [{ name: `${service} validation report`, location: "Model risk › Validation reports" }],
		discrimination: null,
		proxy: null,
		status,
		createdByUserId: by(dataScientist),
		updatedByUserId: by(dataScientist),
		submittedByUserId: status === "draft" ? null : by(dataScientist),
		submittedAt: status === "draft" ? null : new Date(now - (daysAgo - 1) * DAY),
		signedOffByUserId: status === "signed_off" ? by(legalLead) : null,
		signedOffAt: status === "signed_off" ? new Date(now - (daysAgo - 3) * DAY) : null,
		signOffNotes: status === "signed_off" ? "Reviewed the method and results; agreed with the decision." : "",
		createdAt: new Date(now - (daysAgo + 2) * DAY),
	});
	const validations = [
		V(1, "support-assistant", 64, "periodic", "external", "Kestrel Ridge Analytics (independent validator)", true, ["accuracy", "performance_degradation", "unfair_trade_practices"], "Blind review of 400 sampled conversations against the support knowledge base; refusal and escalation behaviour tested with a scripted set.", "Answer accuracy 94% (target 90%). Escalation to a person correct in 97% of sampled cases. No unfair or misleading statements found.", "no_action", "Meets the bar; next periodic validation in twelve months.", "signed_off"),
		V(2, "contract-reviewer", 150, "pre_deployment", "internal", "Northwind Model Risk (independent of the Legal engineering team)", true, ["accuracy", "other"], "Clause extraction compared with counsel's mark-up on 120 past contracts.", "Clause recall 91%, precision 96%. Every output still goes to a person for review.", "change_controls", "Keep human review of every output mandatory.", "signed_off"),
		V(3, "invoice-extractor", 120, "periodic", "internal", "Finance systems team", false, ["accuracy", "model_drift"], "Field-level comparison of 300 invoices with the ledger entries.", "Field accuracy 97%; vendor-name field weakest at 92%.", "no_action", "", "signed_off"),
		V(4, "sales-email-drafter", 410, "pre_deployment", "internal", "Sales operations", false, ["accuracy", "unfair_trade_practices"], "Review of 150 drafted emails for factual claims and pricing statements.", "No pricing commitments made; two drafts overstated delivery times, prompt changed.", "change_model", "System prompt tightened on delivery commitments.", "signed_off"),
		V(5, "analytics-copilot", 6, "periodic", "internal", "Northwind Model Risk", true, ["accuracy", "performance_degradation"], "Generated SQL checked against analyst-written queries for 80 questions.", "Correct results for 88% of questions (target 85%); timeouts on two large joins.", "change_controls", "Query timeout lowered; aggregates only.", "in_review"),
		V(6, "internal-search", 95, "periodic", "internal", "Engineering productivity team", false, ["accuracy"], "Relevance judged on 200 queries from the search logs, by two engineers.", "Top-3 relevance 89%.", "no_action", "", "signed_off"),
	];
	const cadences = [
		{ databaseConfigId: cfg, assetKey: "*", months: 12, revalidateDays: 30, updatedByUserId: by(legalLead) },
		// Customer-facing: twice a year.
		{ databaseConfigId: cfg, assetKey: appKey("support-assistant"), months: 6, revalidateDays: 21, updatedByUserId: by(legalLead) },
	];
	const changes = [
		{
			id: "demo_material_change_1",
			databaseConfigId: cfg,
			assetKey: appKey("contract-reviewer"),
			assetName: "contract-reviewer",
			changedOn: dayAt(now, -18),
			kinds: ["model"],
			description: "Default model moved to a newer Claude Sonnet release; clause prompts unchanged.",
			revalidateBy: dayAt(now, 12),
			resolvedByValidationId: null,
			resolvedAt: null,
			createdByUserId: by(legalAuthor),
			updatedByUserId: by(legalAuthor),
			createdAt: new Date(now - 18 * DAY),
		},
	];
	const bins = (pairs) => pairs.map(([label, expected, actual]) => ({ label, expected, actual, contribution: Number(((actual - expected) * Math.log(actual / expected)).toFixed(4)) }));
	const psi = (b) => Number(b.reduce((s, x) => s + x.contribution, 0).toFixed(3));
	const D = (n, service, daysAgo, variable, binPairs, notes) => {
		const b = bins(binPairs);
		const value = psi(b);
		return {
			id: `demo_drift_${n}`,
			databaseConfigId: cfg,
			assetKey: appKey(service),
			assetName: service,
			measuredOn: dayAt(now, -daysAgo),
			metric: "psi",
			variable,
			value,
			warnAt: 0.1,
			actAt: 0.25,
			level: value >= 0.25 ? "act" : value >= 0.1 ? "watch" : "stable",
			baselineLabel: "Validation sample",
			currentLabel: "Last 30 days",
			bins: b,
			notes,
			createdByUserId: by(dataScientist),
			updatedByUserId: by(dataScientist),
			createdAt: new Date(now - daysAgo * DAY),
		};
	};
	const monitoring = [
		D(1, "support-assistant", 3, "answer confidence", [["< 0.5", 0.08, 0.09], ["0.5–0.7", 0.22, 0.23], ["0.7–0.9", 0.45, 0.44], ["≥ 0.9", 0.25, 0.24]], ""),
		D(2, "invoice-extractor", 2, "extraction confidence", [["< 0.5", 0.05, 0.16], ["0.5–0.7", 0.15, 0.27], ["0.7–0.9", 0.4, 0.33], ["≥ 0.9", 0.4, 0.24]], "A new supplier's invoice layout since the start of the month; low-confidence fields go to manual entry. Revalidate before quarter close."),
		D(3, "analytics-copilot", 5, "question length", [["short", 0.3, 0.18], ["medium", 0.5, 0.48], ["long", 0.2, 0.34]], "Longer questions after the analytics training; watching."),
	];
	return { validations, cadences, changes, monitoring };
}

// ---------------------------------------------------------------- inbound

/**
 * Agents from other organisations calling Northwind's partner API with agent
 * passports, over the last 30 days, under a receiver policy in Observe mode:
 * nothing is blocked; what Enforce would deny shows as denied. Operators are
 * fictional companies on .example domains; people behind an agent appear only
 * as the passport's pairwise id.
 */
function buildInbound(world, ids, now) {
	const cfg = ids.databaseConfigId;
	const rng = createRng(`${world.seed}:inbound`);
	const legalLead = colleagueFor(world, "Legal", 0);
	const policy = {
		id: "demo_inbound_policy",
		databaseConfigId: cfg,
		mode: "observe",
		requireAgent: true,
		operators: [],
		requireOnBehalfOf: false,
		online: false,
		minAssurance: "named",
		updatedByUserId: legalLead ? legalLead.id : ids.userId,
		createdAt: new Date(now - 45 * DAY),
	};
	const issuer = "https://passports.shield360.example";
	const receiver = "partners.northwind-demo.example";
	const operators = [
		{ id: "org_contoso_retail", name: "Contoso Retail", domain: "contoso-retail.example", agents: [["agt_contoso_reorder", "reorder-planner", "low", ["orders:read", "inventory:read"]]], assurance: "delegated", weight: 6 },
		{ id: "org_fabrikam_logistics", name: "Fabrikam Logistics", domain: "fabrikam-logistics.example", agents: [["agt_fabrikam_tracker", "shipment-tracker", "low", ["shipments:read"]], ["agt_fabrikam_claims", "claims-assistant", "medium", ["shipments:read", "claims:write"]]], assurance: "named", weight: 5 },
		{ id: "org_tailspin_procure", name: "Tailspin Procurement", domain: "tailspin-procure.example", agents: [["agt_tailspin_quote", "quote-requester", "medium", ["catalog:read", "quotes:write"]]], assurance: "unverified", weight: 3 },
	];
	const routes = { "orders:read": ["/v1/orders", "GET"], "inventory:read": ["/v1/inventory", "GET"], "shipments:read": ["/v1/shipments", "GET"], "claims:write": ["/v1/claims", "POST"], "catalog:read": ["/v1/catalog", "GET"], "quotes:write": ["/v1/quotes", "POST"] };
	const pairwise = (op, n) => `pw_${createHmac("sha256", `${world.seed}:inbound`).update(`${op}:${n}`).digest("hex").slice(0, 16)}`;
	const decisions = [];
	const total = 180;
	for (let i = 0; i < total; i++) {
		const checkedAt = new Date(now - rng.int(5, 30 * 24 * 60) * 60 * 1000);
		const roll = rng.float(0, 1);
		const base = { id: `demo_inbound_${String(i + 1).padStart(3, "0")}`, databaseConfigId: cfg, checkedAt, createdAt: checkedAt, receiver, issuer: "" };
		if (roll < 0.1) {
			// No passport: a script or an agent that does not carry one. Required, so Enforce would deny it.
			const [route, method] = rng.pick(Object.values(routes));
			decisions.push({ ...base, status: "absent", decision: "deny", blocked: false, reason: "absent", route, method });
			continue;
		}
		const op = rng.weighted(operators.map((o) => [o, o.weight]));
		const [agentId, agentName, risk, scopes] = rng.pick(op.agents);
		const scope = rng.pick(scopes);
		const [route, method] = routes[scope];
		const passport = {
			...base,
			agentId,
			agentName,
			operatorId: op.id,
			operatorName: op.name,
			operatorDomain: op.domain,
			agentStatus: "enrolled",
			agentEnvironment: "Production",
			agentRisk: risk,
			agentOwnerDomain: op.domain,
			agentReviewedAt: new Date(now - rng.int(10, 80) * DAY),
			agentEnrolledAt: new Date(now - rng.int(90, 240) * DAY),
			scopes,
			issuer,
			passportId: `jti_${rng.hex(16)}`,
			expiresAt: new Date(checkedAt.getTime() + 5 * 60 * 1000),
			route,
			method,
		};
		if (roll < 0.135) {
			// A passport presented twice, or one whose signature does not check out.
			const reason = rng.chance(0.6) ? "replayed" : "bad_signature";
			decisions.push({ ...passport, status: "invalid", decision: "deny", blocked: false, reason });
			continue;
		}
		const person = op.assurance === "unverified" || rng.chance(0.85) ? { onBehalfOfId: pairwise(op.id, rng.int(1, 6)), onBehalfOfDomain: op.assurance === "unverified" ? "mail.example" : op.domain, assurance: op.assurance } : { onBehalfOfId: "", onBehalfOfDomain: "", assurance: "" };
		const mandate = person.assurance === "delegated" ? { mandateId: `mdt_${rng.hex(10)}`, mandateExpiresAt: new Date(checkedAt.getTime() + 14 * DAY) } : { mandateId: "", mandateExpiresAt: null };
		// Named or better is required: an unverified person behind the agent would be denied under Enforce.
		const tooLow = person.assurance === "unverified";
		decisions.push({ ...passport, ...person, ...mandate, status: "verified", decision: tooLow ? "deny" : "allow", blocked: false, reason: tooLow ? "assurance_too_low" : "" });
	}
	decisions.sort((a, b) => b.checkedAt - a.checkedAt);
	return { policy, decisions };
}

module.exports = { buildCases, buildVendors, buildModelTesting, buildInbound, subjectHash };
