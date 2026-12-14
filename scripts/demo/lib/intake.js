// SHIELD: AI intake — the demo's AI requests and their steps.
//
// Pure, like the rest of the seeder: given the world, the demo ids and "now",
// it returns the rows. Ids are derived from the seed, so a link to a request
// keeps working across resets; dates are relative to now.
//
// Eight requests, one or more in every status, each with the steps that led
// there (submit, then start_review, request_info, respond, approve, reject or
// withdraw), as the app's workflow records them (intake/workflow.ts), and the
// effects a decision records (intake/effects.ts):
//
//   o4-mini         approved 45 days ago; the approved-model list gained it
//                   (it lists models, and the provider was already on it), and
//                   the inventory records the decision by exception
//   Perplexity      approved after a question was answered; its approval
//                   lapses in 9 days, so the expiring alert has fired
//   Jira MCP server approved, not yet seen by the inventory (no asset to record)
//   v0              rejected 37 days ago; still used from the browser, which the
//                   open "rejected and still in use" finding (compliance.js) tracks
//   Granola         submitted 2 days ago: waits for review, within the 14-day target
//   Codex           in review, started 4 days ago
//   Ollama          the demo visitor's own request; the reviewer asked a question
//   Gamma           withdrawn by its requester
//
// Requests are made and reviewed by the demo's colleague accounts
// (colleagues.js): Northwind people who are members of the demo organisation
// and can never sign in, so every screen names a person. The Legal lead
// (Compliance officer) took the past decisions; the two requests waiting for
// review were made by colleagues, so the visitor can review them. The
// visitor's own request (Ollama) is reviewed by the Legal lead: nobody
// decides their own.

const { createHash } = require("node:crypto");

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** A cuid-shaped id (intake/types.ts isIntakeId) derived from the seed. */
const intakeId = (seed, label) => `c${createHash("sha256").update(`${seed}:intake:${label}`).digest("hex").slice(0, 24)}`;
const { colleagueId } = require("./colleagues");

/** A Northwind person's demo colleague account (colleagues.js). */
const memberId = (person) => colleagueId(person);
/** A UTC day as alerts word it (report-format.ts reportDay): "Oct 9, 2026". */
const dayText = (date) => date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** The end of the UTC day `days` from now, as an approval's expiry is stored (workflow.ts endOfDay). */
function endOfDayIn(now, days) {
	const d = new Date(now + days * DAY);
	return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + DAY - 1);
}

/**
 * The UTC day, in days before today, the first request was submitted. The
 * control history (compliance.js) reads intake.decisions as not applicable
 * before it, as the app does with no requests.
 */
const FIRST_REQUEST_DAYS_AGO = 47;

/** The model the approved-model list gained through a request (postgres.js appends it to the seeded list). */
const APPROVED_MODEL = { vendor: "openai", model: "o4-mini" };

/** The fields each step sets, as applyStep records them (workflow.ts). */
const CHANGED = {
	submit: [],
	start_review: ["reviewerUserId"],
	request_info: ["infoQuestion", "infoAnswer", "reviewerUserId"],
	respond: ["infoAnswer"],
	approve: ["riskRating", "owner", "conditions", "decisionExpiresAt", "rejectionReason", "reviewerUserId", "decidedAt"],
	reject: ["rejectionReason", "conditions", "decisionExpiresAt", "reviewerUserId", "decidedAt"],
	withdraw: [],
};
const TO = { submit: "submitted", start_review: "in_review", request_info: "more_info", respond: "submitted", approve: "approved", reject: "rejected", withdraw: "withdrawn" };
const REQUESTER_STEPS = ["submit", "respond", "withdraw", "update"];

/**
 * @param world buildWorld()
 * @param ids   the demo ids (seed.js demoIds)
 * @param now   ms
 * @returns {{ requests, events, alerts, inventory, approvedModels }}
 *   inventory: the decisions to record on the seeded inventory rows, by asset key
 *   approvedModels: model names the approved-model list gained through a request
 */
function buildIntake(world, ids, now) {
	// On the UTC day `days` before today, `hours` before 14:00: a step falls on the
	// same calendar day whatever time the seeder runs, so the control history
	// can say exactly from which day requests exist (FIRST_REQUEST_DAYS_AGO).
	const today = Math.floor(now / DAY) * DAY;
	const at = (days, hours = 0) => new Date(today - days * DAY + (14 - hours) * HOUR);
	const inDept = (dept) => world.people.filter((p) => p.department === dept);
	const lead = (dept) => inDept(dept)[0];
	const member = (dept, n = 1) => inDept(dept)[Math.min(n, inDept(dept).length - 1)];
	const visitor = ids.userId;
	const legalLead = memberId(lead("Legal"));
	// Past decisions were the Compliance officer's.
	const reviewerOf = legalLead;

	const specs = [
		{
			key: "o4-mini",
			requester: memberId(member("Data Science", 1)),
			reviewer: reviewerOf,
			assetType: "model",
			assetKey: `model:${APPROVED_MODEL.model}`,
			name: APPROVED_MODEL.model,
			vendor: APPROVED_MODEL.vendor,
			purpose: "Reasoning model for the analytics copilot's multi-step questions about order trends.",
			useCase: "Analytics copilot",
			users: "Data Science",
			justification: "gpt-4.1 times out on long chains of SQL; o4-mini answers them at a third of the cost in our tests.",
			dataCategories: [],
			requestedDays: 180,
			steps: [["submit", FIRST_REQUEST_DAYS_AGO, 3], ["start_review", 46, 5], ["approve", 45, 2]],
			decision: { riskRating: "low", owner: lead("Data Science").displayName, conditions: "Team API keys only; no customer personal data in prompts; spend reviewed monthly.", expiresInDays: 135 },
			effects: [
				{ kind: "inventory", outcome: "applied", code: "approved_by_exception" },
				{ kind: "approved_models", outcome: "applied", code: "model_added" },
			],
		},
		{
			key: "perplexity",
			requester: memberId(member("Marketing", 1)),
			reviewer: reviewerOf,
			assetType: "tool",
			assetKey: "tool:perplexity",
			name: "Perplexity",
			vendor: "perplexity",
			purpose: "Search assistant with cited sources for competitor and market research.",
			useCase: "Market research",
			users: "Marketing",
			justification: "Already used from the browser by the team; a pilot lets us judge it before the vendor agreement is signed.",
			dataCategories: [],
			requestedDays: 45,
			infoQuestion: "Will anything other than public web content be pasted into it?",
			infoAnswer: "No: public sources and our own published pages only. Campaign plans stay in the approved assistants.",
			steps: [["submit", 40, 6], ["request_info", 38, 4], ["respond", 37, 7], ["start_review", 35, 3], ["approve", 34, 5]],
			decision: { riskRating: "medium", owner: lead("Marketing").displayName, conditions: "Pilot for Marketing only; public information only, no customer or internal documents.", expiresInDays: 9 },
			// The vendor had no decision of its own, so it was approved with the tool (effects.ts).
			vendorApproved: true,
			effects: [
				{ kind: "inventory", outcome: "applied", code: "approved_by_exception" },
				{ kind: "inventory", outcome: "applied", code: "vendor_approved_by_exception" },
			],
			expiringAlert: true,
		},
		{
			key: "jira-mcp",
			requester: memberId(member("Customer Support", 1)),
			reviewer: reviewerOf,
			assetType: "mcp_server",
			assetKey: null,
			name: "Jira MCP server",
			vendor: "atlassian",
			purpose: "Lets the support triage agent read and label tickets in the support project.",
			useCase: "Ticket triage",
			users: "Customer Support",
			justification: "Triage today copies tickets by hand into the assistant; the server keeps them in the tracker.",
			dataCategories: ["email", "phone"],
			requestedDays: 180,
			steps: [["submit", 22, 2], ["start_review", 21, 6], ["approve", 20, 4]],
			decision: { riskRating: "medium", owner: lead("Customer Support").displayName, conditions: "Read and label only, in the support project; behind the gateway with personal data masked.", expiresInDays: 160 },
			// Not yet seen by the inventory, and an MCP server has no key until it is.
			effects: [{ kind: "inventory", outcome: "skipped", code: "no_asset" }],
			decidedAlert: true,
		},
		{
			key: "v0",
			requester: memberId(member("Product", 1)),
			reviewer: reviewerOf,
			assetType: "tool",
			assetKey: "tool:v0",
			name: "v0",
			vendor: "vercel",
			purpose: "Generate front-end mock-ups from prompts for design reviews.",
			useCase: "UI prototyping",
			users: "Product",
			justification: "Speeds up early design reviews; the designers already tried it.",
			dataCategories: ["api_key"],
			requestedDays: 90,
			steps: [["submit", 39, 4], ["start_review", 38, 6], ["reject", 37, 3]],
			rejectionReason: "Code and components would be uploaded to a vendor with no agreement in place. Use the approved coding assistants for prototypes.",
			effects: [{ kind: "inventory", outcome: "applied", code: "rejected" }],
		},
		{
			key: "granola",
			requester: memberId(member("Sales", 1)),
			reviewer: null,
			assetType: "tool",
			assetKey: "tool:granola",
			name: "Granola",
			vendor: "granola",
			purpose: "Meeting notes and summaries for customer calls.",
			useCase: "Call notes",
			users: "Sales",
			justification: "Two account executives already trialled it; notes would replace hand-written call summaries.",
			dataCategories: ["email", "phone"],
			requestedDays: 90,
			steps: [["submit", 2, 3]],
		},
		{
			key: "codex",
			requester: memberId(member("Engineering", 2)),
			reviewer: reviewerOf,
			assetType: "tool",
			assetKey: "tool:codex",
			name: "Codex",
			vendor: "openai",
			purpose: "Terminal coding agent for refactors in the platform repositories.",
			useCase: "Writing code from the terminal",
			users: "Engineering (platform team)",
			justification: "Moves the engineers who use it with personal API keys onto the team plan, where spend is visible.",
			dataCategories: ["api_key", "token"],
			requestedDays: 180,
			steps: [["submit", 6, 5], ["start_review", 4, 2]],
		},
		{
			key: "ollama",
			requester: visitor,
			reviewer: legalLead,
			assetType: "tool",
			assetKey: "tool:ollama",
			name: "Ollama",
			vendor: "local",
			purpose: "Run open-weight models on the laptop for offline experiments.",
			useCase: "Offline experiments",
			users: "Data Science",
			justification: "Nothing leaves the machine, and it avoids API cost for exploratory work.",
			dataCategories: ["email"],
			requestedDays: 90,
			infoQuestion: "Which models will be pulled, and will any customer or employee data be loaded into them?",
			steps: [["submit", 5, 4], ["request_info", 3, 6]],
		},
		{
			key: "gamma",
			requester: memberId(member("Marketing", 2)),
			reviewer: null,
			assetType: "tool",
			assetKey: null,
			name: "Gamma",
			vendor: "gamma",
			purpose: "Generate slide decks from outlines.",
			useCase: "Presentations",
			users: "Marketing",
			justification: "Faster first drafts of campaign decks.",
			dataCategories: [],
			requestedDays: 30,
			steps: [["submit", 15, 5], ["withdraw", 12, 2]],
		},
	];

	const requests = [];
	const events = [];
	const alerts = [];
	const inventory = {};
	for (const spec of specs) {
		const id = intakeId(world.seed, spec.key);
		const stepAt = spec.steps.map(([, days, hours]) => at(days, hours));
		const last = spec.steps[spec.steps.length - 1][0];
		const status = TO[last];
		const decidedAt = status === "approved" || status === "rejected" ? stepAt[stepAt.length - 1] : null;
		const expires = status === "approved" ? endOfDayIn(now, spec.decision.expiresInDays) : null;
		const asked = spec.steps.some(([a]) => a === "request_info");
		const reviewed = spec.steps.some(([a]) => !REQUESTER_STEPS.includes(a));
		let from = null;
		spec.steps.forEach(([action], i) => {
			const to = TO[action];
			events.push({
				id: intakeId(world.seed, `${spec.key}:event:${i}`),
				requestId: id,
				databaseConfigId: ids.databaseConfigId,
				action,
				fromStatus: from,
				toStatus: to,
				changed: CHANGED[action],
				actorUserId: REQUESTER_STEPS.includes(action) ? spec.requester : spec.reviewer,
				createdAt: stepAt[i],
			});
			from = to;
		});
		const row = {
			id,
			databaseConfigId: ids.databaseConfigId,
			requesterUserId: spec.requester,
			assetType: spec.assetType,
			assetKey: spec.assetKey,
			name: spec.name,
			vendor: spec.vendor,
			purpose: spec.purpose,
			useCase: spec.useCase,
			dataCategories: spec.dataCategories,
			users: spec.users,
			justification: spec.justification,
			requestedDays: spec.requestedDays,
			status,
			infoQuestion: asked ? spec.infoQuestion : "",
			infoAnswer: asked && spec.infoAnswer ? spec.infoAnswer : "",
			riskRating: status === "approved" ? spec.decision.riskRating : null,
			owner: status === "approved" ? spec.decision.owner : "",
			conditions: status === "approved" ? spec.decision.conditions : "",
			decisionExpiresAt: expires,
			rejectionReason: status === "rejected" ? spec.rejectionReason : "",
			reviewerUserId: reviewed ? spec.reviewer : null,
			decidedAt,
			effects: decidedAt ? spec.effects : null,
			riskId: null,
			expiringAlertedFor: spec.expiringAlert ? expires : null,
			updatedByUserId: REQUESTER_STEPS.includes(last) ? spec.requester : spec.reviewer,
			createdAt: stepAt[0],
			updatedAt: stepAt[stepAt.length - 1],
		};
		requests.push(row);

		// What the decision recorded on the inventory asset (effects.ts applyDecisionEffects).
		if (decidedAt && row.assetKey) {
			inventory[row.assetKey] =
				status === "approved"
					? {
							owner: row.owner,
							purpose: row.purpose,
							useCase: row.useCase,
							riskRating: row.riskRating,
							// As INTAKE_RISK_RATIONALE words it.
							riskRationale: `Rated when AI request ${id} was approved.`,
							statusOverride: "exception",
							conditions: row.conditions,
							decisionExpiresAt: expires,
							reviewedAt: decidedAt,
							decidedAt,
							decidedByUserId: spec.reviewer,
						}
					: { statusOverride: "rejected", conditions: "", decisionExpiresAt: null, reviewedAt: decidedAt, decidedAt, decidedByUserId: spec.reviewer };
			// As INTAKE_VENDOR_CONDITIONS words it.
			if (status === "approved" && spec.vendorApproved) {
				inventory[`vendor:${spec.vendor}`] = { statusOverride: "exception", conditions: `Approved with AI request ${id}, for that request's use only.`, decisionExpiresAt: expires, reviewedAt: decidedAt, decidedAt, decidedByUserId: spec.reviewer };
			}
		}

		// The alerts the app raises, worded as intake/alerts.ts words them: no free text.
		const type = { tool: "AI tool", model: "Model", mcp_server: "MCP server or API" }[spec.assetType] || spec.assetType;
		const alert = (kind, extra) => ({
			id: intakeId(world.seed, `${spec.key}:alert:${kind}`),
			organisationId: ids.organisationId,
			projectId: ids.projectId,
			databaseConfigId: ids.databaseConfigId,
			kind,
			link: `/compliance/ai-requests?request=${encodeURIComponent(id)}`,
			occurrences: 1,
			acknowledgedAt: null,
			acknowledgedByEmail: null,
			...extra,
			lastSeenAt: extra.firedAt,
		});
		if (status === "submitted") {
			const dedupeKey = `intake:submitted:${id}:${row.updatedAt.toISOString()}`;
			const n = row.dataCategories.length;
			alerts.push(
				alert("intake.submitted", {
					severity: "info",
					title: row.assetKey ? `AI request for ${row.name} waits for review (${type})` : `AI request waits for review (${type})`,
					body: `${n} ${n === 1 ? "kind" : "kinds"} of sensitive data declared; ${row.requestedDays} days requested. Open the request to review it.`,
					dedupeKey,
					openKey: dedupeKey,
					attributes: { assetType: row.assetType, status, dataCategories: n, requestedDays: row.requestedDays },
					status: "firing",
					firedAt: row.createdAt,
					resolvedAt: null,
				})
			);
		}
		if (spec.decidedAlert) {
			const day = expires.toISOString().slice(0, 10);
			alerts.push(
				alert("intake.decided", {
					severity: "info",
					title: row.assetKey ? `AI request for ${row.name} approved (${type})` : `AI request approved (${type})`,
					body: `Approved as ${row.riskRating} risk until ${dayText(expires)}. The AI inventory records the decision.`,
					dedupeKey: `intake:decided:${id}`,
					openKey: null,
					attributes: { assetType: row.assetType, status, riskRating: row.riskRating, expires: day },
					status: "resolved",
					firedAt: decidedAt,
					resolvedAt: new Date(decidedAt.getTime() + 2 * HOUR),
				})
			);
		}
		if (spec.expiringAlert) {
			const day = expires.toISOString().slice(0, 10);
			const dedupeKey = `intake:expiring:${id}:${day}`;
			// Raised by the daily job on the first day the approval was within 14 days of lapsing.
			const firedAt = new Date(Math.min(expires.getTime() - 14 * DAY + DAY + 3 * HOUR, now - HOUR));
			alerts.push(
				alert("intake.expiring", {
					severity: "warning",
					title: row.assetKey ? `Approval of ${row.name} lapses soon (${type})` : `AI approval lapses soon (${type})`,
					body: `The approval lapses at the end of ${dayText(expires)}. Submit a new request to keep using it.`,
					dedupeKey,
					openKey: dedupeKey,
					attributes: { assetType: row.assetType, riskRating: row.riskRating, expires: day },
					status: "firing",
					firedAt,
					resolvedAt: null,
				})
			);
		}
	}
	return { requests, events, alerts, inventory, approvedModels: [APPROVED_MODEL.model] };
}

module.exports = { buildIntake, intakeId, APPROVED_MODEL, FIRST_REQUEST_DAYS_AGO };
