// SHIELD: the demo's ISO/IEC 42001 management system — the Statement of
// Applicability, ~120 days of daily control status history, findings with
// their corrective actions, internal audits, management reviews and one past
// evidence package.
//
// Pure, like the rest of the seeder: given the world, the demo ids, "now" and
// the risks the seed creates, it returns the rows. Dates are relative to now,
// so the programme always looks current, and every id is derived from the
// seed, so links into a finding or an audit keep working across resets.
//
// One story runs through it, and every part agrees with the others:
//
//   D-120  the daily history starts (a few early days were not recorded)
//   D-110  the Statement of Applicability was first completed
//   D-104  coding agents ran with permission prompts bypassed for 12 days ->
//          finding (A.9.2), fixed, judged effective from the history, closed
//   D-75   new tools went unowned for two weeks -> finding (A.3.2), closed
//   D-74   customer data sent after a warning -> finding (A.4.3, A.7.2); one
//          more slip on D-57, so a reviewer judged the action, then closed
//   D-50   internal audit: a stale API key with no owner (minor NC on A.10.3)
//          -> finding, fixed, closed; evaluator downtime noted (observation)
//   D-26   v0 (a rejected tool) still in use -> finding, open: the one live
//          gap the observed checks show today
//   D-15   management review held and signed off, with its input pack
//   D-14   the AI policy review fell overdue (A.2.4) -> finding, overdue
//   D-12   the collector's AI account reader rolled out and found personal
//          Claude Max, ChatGPT Plus and Cursor Pro accounts (A.9.2, A.10.3):
//          open today (ai-accounts.js)
//   D-8    the suppliers control review fell overdue (A.10.3): no finding
//          yet, so the platform suggests one
//   D+6    the analytics copilot's yearly impact reassessment falls due
//          (impact.js): approved and not overdue, so A.5.2–A.5.5 stay met
//
// The control history is computed from per-check timelines with the same
// rules the real snapshot writer uses (controls/history-model.ts snapshotRows
// and controls/evaluate.ts): a control's status is the worst of its applicable
// checks, a control not applicable in the Statement of Applicability is not
// applicable whatever was observed, and reason codes are the ids of the checks
// behind a gap, then those without evidence. The controls each framework has,
// and the checks behind each, are in controls-catalog.json, which a test keeps
// equal to the app's policy packs.

const { createHash } = require("node:crypto");
const CATALOG = require("./controls-catalog.json");
// SHIELD: AI intake — requests exist from this day on.
const { FIRST_REQUEST_DAYS_AGO } = require("./intake");
// SHIELD: transports.
const { FIRST_TRANSPORT_DAYS_AGO } = require("./transports");
// SHIELD: AI account identity — the collector's account reader reports from this day on.
const { FIRST_ACCOUNT_READING_DAYS_AGO } = require("./ai-accounts");
const { colleagueId, complianceOfficers } = require("./colleagues");

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** How many days of history the demo shows, ending yesterday. */
const HISTORY_DAYS = 120;
/** Early days the history job did not record (it was being rolled out), and one outage. */
const NOT_RECORDED_DAYS = [120, 119, 117, 114, 66];
/** When the Statement of Applicability was first completed, in days before today. */
const SOA_COMPLETED_DAYS_AGO = 110;

const PRESENCE_WINDOW_DAYS = 7;
const BREACH_WINDOW_DAYS = 1;
const ATTESTATION = "soa.attestation";
const FINDINGS_ROLLUP = "findings.rollup";
const SOA_NOT_APPLICABLE = "soa.not_applicable";
const ISO = "iso_42001";

/** Finding categories rolled up at environment level (controls/checks.ts categoryRollup); the rest are untracked. */
const TRACKED_CATEGORIES = ["prompt_injection", "policy", "tool_misuse", "coding_agent", "harness", "evaluation"];

/**
 * What each evidence check said on the days it was not met, in days before
 * today, both ends included. Every other day a check is met, except the
 * standing states in STANDING.
 */
const EPISODES = [
	{ check: "alerting.configured", status: "gap", from: 118, to: 112 },
	{ check: "oversight.coding_agents", status: "gap", from: 104, to: 93 },
	{ check: "inventory.ownership", status: "gap", from: 75, to: 61 },
	{ check: "data_protection.violations", status: "gap", from: 74, to: 71 },
	{ check: "models.unapproved_use", status: "gap", from: 63, to: 63 },
	{ check: "data_protection.violations", status: "gap", from: 57, to: 57 },
	{ check: "evaluations.running", status: "no_evidence", from: 52, to: 47 },
	{ check: "third_party.key_hygiene", status: "gap", from: 45, to: 30 },
	{ check: "models.unapproved_use", status: "gap", from: 31, to: 31 },
	// v0, rejected in the inventory, still used from the browser: open today.
	{ check: "inventory.rejected_in_use", status: "gap", from: 26, to: 1 },
];

/**
 * Checks that are not "met" on any day: activity provenance recording is off
 * in the hosted deployment (not applicable), and no repository is connected
 * to the demo, so the developer-standards checks have no evidence.
 */
function standingStatus(check, daysAgo) {
	if (check === "provenance.recorded") return "not_applicable";
	// SHIELD: AI intake — not applicable until the first request, as the app reads an environment with none.
	if (check === "intake.decisions" && daysAgo > FIRST_REQUEST_DAYS_AGO) return "not_applicable";
	// SHIELD: transports — not applicable until the first transport, as the app reads an environment with none.
	if (check === "transports.controlled" && daysAgo > FIRST_TRANSPORT_DAYS_AGO) return "not_applicable";
	// SHIELD: AI account identity — not applicable before the first reading;
	// from it on, the personal Claude Max, ChatGPT Plus and Cursor Pro
	// accounts the reader found are a gap (A.9.2, A.10.3), open today.
	if (check === "accounts.company_only") return daysAgo > FIRST_ACCOUNT_READING_DAYS_AGO ? "not_applicable" : "gap";
	if (check.startsWith("repo.")) return "no_evidence";
	// SHIELD: agent data gateway — not applicable before the data dictionary existed (data-gateway.js, 35 days ago).
	if (check === "data.governed_access" && daysAgo > 35) return "not_applicable";
	// SHIELD: agent authorization — not applicable before agents were enrolled
	// (agent-authorization.js, 60 days ago); met since: every agent has an owner
	// and a purpose, and the release writer's review is 10 days late, inside
	// the grace before a late review is a gap (agent-authorization/evidence.ts).
	if (check === "agents.authorized" && daysAgo > 60) return "not_applicable";
	// SHIELD: agent identity coverage — the same: every agent seen has an active owner since enrolment.
	if (check === "agents.owned" && daysAgo > 60) return "not_applicable";
	// SHIELD: Microsoft 365 Copilot — not applicable before its connector was added (m365-copilot.js, 60 days ago).
	if (check === "copilot.interactions_recorded" && daysAgo > 60) return "not_applicable";
	return null;
}

/** A check's status `daysAgo` days before today. */
function checkStatusOn(check, daysAgo) {
	const standing = standingStatus(check, daysAgo);
	if (standing) return standing;
	for (const e of EPISODES) if (e.check === check && daysAgo <= e.from && daysAgo >= e.to) return e.status;
	return "met";
}

/** What a category's environment-level roll-up said: anything through that day is a gap. */
function categoryThrough(category, daysAgo) {
	const gap = (check) => checkStatusOn(check, daysAgo) === "gap";
	if (category === "policy") return gap("data_protection.violations") || gap("models.unapproved_use");
	if (category === "coding_agent") return gap("oversight.coding_agents");
	if (category === "prompt_injection") return gap("injection.detections");
	return false;
}

function findingsRollupOn(categories, daysAgo) {
	const tracked = categories.filter((c) => TRACKED_CATEGORIES.includes(c));
	if (!tracked.length) return "not_applicable";
	return tracked.some((c) => categoryThrough(c, daysAgo)) ? "gap" : "met";
}

const RANK = { met: 1, no_evidence: 2, gap: 3 };
function worstStatus(statuses) {
	let worst = "not_applicable";
	for (const s of statuses) {
		if (s === "not_applicable") continue;
		if (worst === "not_applicable" || RANK[s] > RANK[worst]) worst = s;
	}
	return worst;
}

// ---------------------------------------------------------------- time

const startOfDay = (ms) => {
	const d = new Date(ms);
	return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

function clock(now) {
	const today = startOfDay(now);
	return {
		now,
		today,
		/** The UTC midnight `daysAgo` days before today (negative: ahead). */
		day: (daysAgo) => new Date(today - daysAgo * DAY),
		/** A moment on that day, at `hour` UTC, never after now. */
		at: (daysAgo, hour = 10, minute = 0) => new Date(Math.min(today - daysAgo * DAY + hour * HOUR + minute * 60_000, now)),
	};
}

/** A cuid-shaped id (lowercase letters and digits) that is the same on every run with the same seed. */
const stableId = (seed, label) => `c${createHash("sha256").update(`${seed}:${label}`).digest("hex").slice(0, 24)}`;

/** A quarter label for titles: "Q3 2026". */
const quarterOf = (date) => `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()}`;

// ---------------------------------------------------------------- Statement of Applicability

const NOT_APPLICABLE = {
	"A.7.3": "Northwind does not train or fine-tune models: it uses vendors' foundation models through their APIs under a DPA, so it acquires no data to develop AI systems.",
	"A.7.4": "No training or fine-tuning data is prepared or held. Retrieval sources for the internal search and support assistant are covered by A.4.3 and A.7.2.",
	"A.7.5": "Provenance of development data does not arise: no datasets are used to train or fine-tune models. Activity provenance of agents is covered by A.6.2.7.",
	"A.7.6": "No data is prepared for model training. Prompt templates and retrieval indexes are documented under A.6.2.3.",
};
/** Nobody has decided yet: whether Northwind provides AI to its customers is with Legal. */
const UNDECIDED = ["A.10.4"];
/** Applicable controls whose review is overdue today: [days ago it was last reviewed, review cadence in days]. */
const OVERDUE = { "A.2.4": [104, 90], "A.10.3": [68, 60] };

/** Which department owns each clause of Annex A. */
const CLAUSE_OWNERS = {
	"A.2": "Legal",
	"A.3": "Legal",
	"A.4": "Engineering",
	"A.5": "Legal",
	"A.6": "Engineering",
	"A.7": "Data Science",
	"A.8": "Customer Support",
	"A.9": "Engineering",
	"A.10": "Finance",
};

const EVIDENCE_BASE = "https://handbook.northwind-demo.example/ai-management";
const EVIDENCE = {
	"A.2": "ai-policy",
	"A.3": "roles-and-responsibilities",
	"A.4": "ai-resources-register",
	"A.5": "impact-assessments",
	"A.6": "ai-system-lifecycle",
	"A.7": "data-for-ai-systems",
	"A.8": "information-for-interested-parties",
	"A.9": "responsible-use",
	"A.10": "third-parties",
};

const clauseOf = (controlId) => controlId.split(".").slice(0, 2).join(".");

function buildSoa(world, ids, c) {
	const iso = CATALOG.find((f) => f.framework === ISO);
	const lead = (dept) => world.people.find((p) => p.department === dept);
	return iso.controls.map((control, i) => {
		const id = control.id;
		const base = { id: stableId(world.seed, `soa:${id}`), databaseConfigId: ids.databaseConfigId, framework: ISO, controlId: id, updatedByUserId: null, reviewRecordedByUserId: null };
		if (UNDECIDED.includes(id)) {
			return { ...base, applicability: "undecided", justification: "", owner: lead("Legal").displayName, evidenceRef: "", reviewCadenceDays: 365, lastReviewedAt: null, reviewedBy: "", createdAt: c.at(SOA_COMPLETED_DAYS_AGO, 11), updatedAt: c.at(9, 15) };
		}
		const owner = lead(CLAUSE_OWNERS[clauseOf(id)]);
		const reviewer = lead("Legal");
		if (NOT_APPLICABLE[id]) {
			return { ...base, applicability: "not_applicable", justification: NOT_APPLICABLE[id], owner: owner.displayName, evidenceRef: `${EVIDENCE_BASE}/statement-of-applicability#${id.toLowerCase().replace(/\./g, "-")}`, reviewCadenceDays: 365, lastReviewedAt: c.at(SOA_COMPLETED_DAYS_AGO, 14), reviewedBy: reviewer.displayName, createdAt: c.at(SOA_COMPLETED_DAYS_AGO, 11), updatedAt: c.at(SOA_COMPLETED_DAYS_AGO, 14) };
		}
		// Reviewed in the last three months, on a six-month or yearly cadence.
		const [reviewedDaysAgo, cadence] = OVERDUE[id] ?? [12 + ((i * 7) % 85), [180, 365][i % 2]];
		return {
			...base,
			applicability: "applicable",
			justification: "",
			owner: owner.displayName,
			evidenceRef: `${EVIDENCE_BASE}/${EVIDENCE[clauseOf(id)]}#${id.toLowerCase().replace(/\./g, "-")}`,
			reviewCadenceDays: cadence,
			lastReviewedAt: c.at(reviewedDaysAgo, 15),
			reviewedBy: id === "A.2.4" ? owner.displayName : reviewer.displayName,
			createdAt: c.at(SOA_COMPLETED_DAYS_AGO, 11),
			updatedAt: c.at(reviewedDaysAgo, 15),
		};
	});
}

// SHIELD: NIST AI RMF — every subcategory attested on the same day as the
// ISO/IEC 42001 statement, owned by the department that runs each function.
const NIST = "nist_ai_rmf";
const NIST_NOT_APPLICABLE = {
	"MEASURE-2.2": "Northwind runs no evaluations with human subjects: AI output is evaluated automatically and by staff reviewing their own work, not in studies with participants.",
	"MANAGE-3.2": "Northwind does not develop AI systems from pre-trained models: it calls vendors' hosted models through their APIs. Those models are monitored under MANAGE-3.1.",
};
/** Nobody has decided yet: whether customers can appeal AI-assisted support outcomes is with Legal, as for ISO A.10.4. */
const NIST_UNDECIDED = ["MEASURE-3.3"];
const NIST_OWNERS = { GOVERN: "Legal", MAP: "Engineering", MEASURE: "Data Science", MANAGE: "Engineering" };
/** Third parties belong to Finance, as A.10 does. */
const nistOwnerDept = (id) => (/^(GOVERN-6|MANAGE-3)\./.test(id) ? "Finance" : NIST_OWNERS[id.split("-")[0]]);

function buildNistSoa(world, ids, c) {
	const nist = CATALOG.find((f) => f.framework === NIST);
	if (!nist) return [];
	const lead = (dept) => world.people.find((p) => p.department === dept);
	const reviewer = lead("Legal");
	return nist.controls.map((control, i) => {
		const id = control.id;
		const anchor = id.toLowerCase().replace(/\./g, "-");
		const base = { id: stableId(world.seed, `soa:${NIST}:${id}`), databaseConfigId: ids.databaseConfigId, framework: NIST, controlId: id, updatedByUserId: null, reviewRecordedByUserId: null };
		if (NIST_UNDECIDED.includes(id)) {
			return { ...base, applicability: "undecided", justification: "", owner: lead("Legal").displayName, evidenceRef: "", reviewCadenceDays: 365, lastReviewedAt: null, reviewedBy: "", createdAt: c.at(SOA_COMPLETED_DAYS_AGO, 12), updatedAt: c.at(9, 16) };
		}
		const owner = lead(nistOwnerDept(id));
		if (NIST_NOT_APPLICABLE[id]) {
			return { ...base, applicability: "not_applicable", justification: NIST_NOT_APPLICABLE[id], owner: owner.displayName, evidenceRef: `${EVIDENCE_BASE}/nist-ai-rmf-profile#${anchor}`, reviewCadenceDays: 365, lastReviewedAt: c.at(SOA_COMPLETED_DAYS_AGO, 15), reviewedBy: reviewer.displayName, createdAt: c.at(SOA_COMPLETED_DAYS_AGO, 12), updatedAt: c.at(SOA_COMPLETED_DAYS_AGO, 15) };
		}
		// Reviewed in the last three months, on a six-month or yearly cadence: none overdue.
		const reviewedDaysAgo = 12 + ((i * 7) % 85);
		return {
			...base,
			applicability: "applicable",
			justification: "",
			owner: owner.displayName,
			evidenceRef: `${EVIDENCE_BASE}/nist-ai-rmf-profile#${anchor}`,
			reviewCadenceDays: [180, 365][i % 2],
			lastReviewedAt: c.at(reviewedDaysAgo, 16),
			reviewedBy: reviewer.displayName,
			createdAt: c.at(SOA_COMPLETED_DAYS_AGO, 12),
			updatedAt: c.at(reviewedDaysAgo, 16),
		};
	});
}

/** The attestation check for an ISO control on a day (controls/attestation.ts), from its entry as recorded. */
function attestationOn(entry, daysAgo, c) {
	if (daysAgo > SOA_COMPLETED_DAYS_AGO || !entry || entry.applicability === "undecided") return "no_evidence";
	if (entry.applicability === "not_applicable") return "not_applicable";
	const dayEnd = c.day(daysAgo).getTime() + DAY;
	const reviewed = entry.lastReviewedAt.getTime();
	// Before its latest review the control was within the review made when the SoA was completed.
	if (reviewed >= dayEnd) return "met";
	return reviewed + entry.reviewCadenceDays * DAY < dayEnd ? "gap" : "met";
}

// ---------------------------------------------------------------- history

/** One framework control on one day, as controls/history.ts writes it. */
function snapshotRow(framework, control, soaEntry, daysAgo, c) {
	const checks = control.checks.map((check) => [check, checkStatusOn(check, daysAgo)]);
	if (control.categories.length) checks.push([FINDINGS_ROLLUP, findingsRollupOn(control.categories, daysAgo)]);
	if (framework.attestable) checks.unshift([ATTESTATION, attestationOn(soaEntry, daysAgo, c)]);
	const counts = { met: 0, gap: 0, no_evidence: 0, not_applicable: 0 };
	for (const [, s] of checks) counts[s] += 1;
	const excluded = framework.attestable && soaEntry?.applicability === "not_applicable" && daysAgo <= SOA_COMPLETED_DAYS_AGO;
	const status = excluded ? "not_applicable" : worstStatus(checks.map(([, s]) => s));
	const reasons = excluded
		? [SOA_NOT_APPLICABLE]
		: Array.from(new Set([...checks.filter(([, s]) => s === "gap").map(([id]) => id), ...checks.filter(([, s]) => s === "no_evidence").map(([id]) => id)]));
	return {
		framework: framework.framework,
		controlId: control.id,
		status,
		checksMet: counts.met,
		checksGap: counts.gap,
		checksNoEvidence: counts.no_evidence,
		checksNotApplicable: counts.not_applicable,
		reasons,
	};
}

function buildSnapshots(world, ids, soa, c) {
	// SHIELD: entries of every attestable framework (ISO/IEC 42001, NIST AI RMF), by framework and control.
	const soaByControl = new Map(soa.map((e) => [`${e.framework}:${e.controlId}`, e]));
	const rows = [];
	for (let daysAgo = HISTORY_DAYS; daysAgo >= 1; daysAgo--) {
		if (NOT_RECORDED_DAYS.includes(daysAgo)) continue;
		const day = c.day(daysAgo);
		// The job runs just after the day ends.
		const createdAt = new Date(day.getTime() + DAY + 35 * 60_000);
		for (const framework of CATALOG) {
			for (const control of framework.controls) {
				rows.push({
					databaseConfigId: ids.databaseConfigId,
					day,
					...snapshotRow(framework, control, framework.attestable ? soaByControl.get(`${framework.framework}:${control.id}`) : undefined, daysAgo, c),
					presenceWindowDays: PRESENCE_WINDOW_DAYS,
					breachWindowDays: BREACH_WINDOW_DAYS,
					createdAt,
				});
			}
		}
	}
	return rows;
}

// ---------------------------------------------------------------- findings

/** The status each workflow action leads to (findings/workflow.ts TRANSITIONS). */
const STEP_TO = {
	contain: "contained",
	record_root_cause: "root_cause_recorded",
	plan_action: "action_planned",
	complete_action: "action_done",
	verify_effectiveness: "effectiveness_verified",
	close: "closed",
	accept: "accepted",
	reopen: "open",
};
/** What each step sets (findings/workflow.ts applyAction), as event `changed` names. */
const STEP_CHANGED = {
	contain: ["containment"],
	record_root_cause: ["rootCause"],
	plan_action: ["actionPlan"],
	complete_action: ["actionDoneAt", "effectivenessReviewAt", "effectivenessBasis", "effectivenessReason"],
	verify_effectiveness: ["effectivenessBasis", "effectivenessReason"],
	close: ["closedAt"],
	accept: ["acceptanceJustification", "acceptanceApprover"],
	reopen: [],
};

/** The effectiveness review date: the start of the UTC day after the review period (findings/workflow.ts). */
const reviewDateOf = (doneAt, reviewDays) => new Date(startOfDay(doneAt.getTime()) + (reviewDays + 1) * DAY);

function findingSpecs(world, risks) {
	const lead = (dept) => world.people.find((p) => p.department === dept);
	const risk = (title) => risks.find((r) => r.title === title)?.id ?? null;
	return [
		{
			key: "coding-bypass",
			source: "control_gap",
			controlIds: ["A.9.2"],
			riskId: risk("Agents with write access to production databases"),
			title: "Coding-agent sessions ran with permission prompts bypassed",
			description: "The daily history recorded a gap on A.9.2 from the first day: sessions in Claude Code and Cursor ran in bypass-permissions mode.",
			severity: "high",
			owner: lead("Engineering").displayName,
			createdDaysAgo: 102,
			dueDaysAgo: 88,
			suggestionKey: "control_gap:iso_42001:A.9.2",
			steps: [
				["contain", 101, { containment: "Bypass mode disabled in the managed settings for every engineer's coding agent." }],
				["record_root_cause", 99, { rootCause: "A shared dotfiles template set bypass-permissions as the default for speed during a migration and was never reverted." }],
				["plan_action", 98, { actionPlan: "Remove the template default, enforce the coding-agent guard in block mode and alert on any bypassed session." }],
				["complete_action", 92, { reviewDays: 14 }],
				["verify_effectiveness", 76, { basis: "history" }],
				["close", 75, {}],
			],
		},
		{
			key: "customer-data",
			source: "control_gap",
			controlIds: ["A.4.3", "A.7.2"],
			riskId: risk("Customer data pasted into consumer chatbots"),
			title: "Customer email addresses sent to ChatGPT after a warning",
			description: "Support agents chose to send prompts containing customer email addresses after the browser extension warned them.",
			severity: "high",
			owner: lead("Customer Support").displayName,
			createdDaysAgo: 73,
			dueDaysAgo: 59,
			suggestionKey: "control_gap:iso_42001:A.4.3",
			steps: [
				["contain", 73, { containment: "Support team briefed the same day; the affected tickets were reviewed and no data left the approved workspace." }],
				["record_root_cause", 71, { rootCause: "The extension only warned on personal data, and the warning offered 'send anyway' with no reason required." }],
				["plan_action", 70, { actionPlan: "Mask personal data in the browser extension instead of warning, and require a reason for any override." }],
				["complete_action", 69, { reviewDays: 21 }],
				["verify_effectiveness", 47, { basis: "manual", effective: true, reason: "One event on the history's gap day was a test account in the sandbox tenant; masking held for every real ticket since the change." }],
				["close", 46, {}],
			],
		},
		{
			key: "unowned-tools",
			source: "control_gap",
			controlIds: ["A.3.2"],
			riskId: risk("Shadow AI: unapproved web tools"),
			title: "New AI tools registered without an owner",
			description: "After the Product rollout, newly seen AI tools stayed in the inventory without an owner for over a week.",
			severity: "medium",
			owner: lead("Legal").displayName,
			createdDaysAgo: 72,
			dueDaysAgo: 58,
			suggestionKey: "control_gap:iso_42001:A.3.2",
			steps: [
				["contain", 71, { containment: "Owners assigned by hand to every tool seen in the last 30 days." }],
				["record_root_cause", 68, { rootCause: "The weekly inventory triage had no named owner while its organizer was on leave." }],
				["plan_action", 67, { actionPlan: "Name a deputy for the inventory triage and route new-asset alerts to the governance channel." }],
				["complete_action", 60, { reviewDays: 14 }],
				["verify_effectiveness", 44, { basis: "history" }],
				["close", 43, {}],
			],
		},
		{
			key: "stale-key",
			source: "internal_audit",
			controlIds: ["A.10.3"],
			riskId: null,
			title: "Stale Anthropic API key with no named owner",
			description: "The internal audit found an API key unused for 90 days that nobody owned.",
			severity: "medium",
			owner: lead("Finance").displayName,
			createdDaysAgo: 38,
			dueDaysAgo: 24,
			audit: "reported",
			steps: [
				["contain", 37, { containment: "The key was disabled in the vendor console the day after the audit." }],
				["record_root_cause", 36, { rootCause: "The prototype it belonged to was retired without an offboarding step for its keys." }],
				["plan_action", 35, { actionPlan: "Delete the key, name an owner for every remaining key and add key hygiene to the monthly cost review." }],
				["complete_action", 30, { reviewDays: 14 }],
				["verify_effectiveness", 14, { basis: "history" }],
				["close", 13, {}],
			],
		},
		{
			key: "rejected-v0",
			source: "control_gap",
			controlIds: ["A.4.4", "A.9.4"],
			riskId: risk("Shadow AI: unapproved web tools"),
			title: "v0 still used after it was rejected",
			description: "v0 was rejected in the AI inventory (code uploaded to an unvetted vendor) but the browser still reports it in use.",
			severity: "high",
			owner: lead("Product").displayName,
			createdDaysAgo: 24,
			dueDaysAgo: -10,
			suggestionKey: "control_gap:iso_42001:A.4.4",
			steps: [
				["contain", 23, { containment: "Product told to stop uploading code; only mock-ups with no customer data while a decision is made." }],
				["record_root_cause", 20, { rootCause: "Designers have no approved tool for UI prototyping, so the rejection left a gap they filled themselves." }],
			],
		},
		// SHIELD: AI account identity — the account reader's first readings (ai-accounts.js).
		{
			key: "personal-ai-accounts",
			source: "manual",
			controlIds: ["A.9.2"],
			riskId: risk("Shadow AI: unapproved web tools"),
			title: "Personal AI accounts used for company work",
			description: "The collector's AI account reader found coding tools signed in to personal Claude Max, ChatGPT Plus and Cursor Pro accounts, and one contractor on an agency's Claude Team, instead of Northwind's Team and Business accounts.",
			severity: "medium",
			owner: lead("Engineering").displayName,
			createdDaysAgo: 10,
			dueDaysAgo: -20,
			steps: [["contain", 9, { containment: "People on personal plans asked to sign in to the company accounts; seats added where the Team plans were short." }]],
		},
		{
			key: "vendor-dependence",
			source: "manual",
			controlIds: ["A.10.2"],
			riskId: risk("Single-vendor dependence for contract review"),
			title: "Contract review depends on a single model vendor",
			description: "contract-reviewer runs on one vendor's models only; an outage stops legal review.",
			severity: "low",
			owner: lead("Legal").displayName,
			createdDaysAgo: 33,
			dueDaysAgo: 3,
			steps: [["accept", 30, { justification: "Manual review is the fallback and volumes are low; revisit when the Q1 vendor review is done.", approver: lead("Finance").displayName }]],
		},
		{
			key: "evaluator-paused",
			source: "manual",
			controlIds: ["A.6.2.4"],
			riskId: null,
			title: "Evaluations paused for six days after a provider key rotation",
			description: "No evaluation ran for six days; nothing alerted on the evaluator being idle.",
			severity: "medium",
			owner: lead("Data Science").displayName,
			createdDaysAgo: 48,
			dueDaysAgo: 8,
			steps: [
				["contain", 47, { containment: "Evaluator re-pointed at the rotated key; the missed days were evaluated from the stored traces." }],
				["record_root_cause", 45, { rootCause: "The evaluator read the provider key from a vault entry the rotation runbook did not list." }],
				["plan_action", 44, { actionPlan: "Add the evaluator to the key rotation runbook and a weekly check that evaluations ran." }],
				["complete_action", 10, { reviewDays: 30 }],
			],
		},
		{
			key: "review-evaluator-alerting",
			source: "management_review",
			controlIds: ["A.6.2.6"],
			riskId: null,
			title: "No alert when evaluations stop running",
			description: "Raised from the management review: evaluator downtime should reach the governance channel.",
			severity: "medium",
			owner: lead("Engineering").displayName,
			createdDaysAgo: 11,
			dueDaysAgo: -20,
			review: "signed_off",
			steps: [
				["contain", 10, { containment: "Weekly manual check of the evaluations page until the alert exists." }],
				["record_root_cause", 8, { rootCause: "Alert rules cover failed evaluations but not the absence of runs." }],
				["plan_action", 6, { actionPlan: "Add an evaluation-silence rule routed to the governance channel." }],
			],
		},
		{
			key: "policy-review-overdue",
			source: "attestation_overdue",
			controlIds: ["A.2.4"],
			riskId: null,
			title: "A.2.4 Periodic review of the AI policy is overdue",
			description: "The attested review of the AI policy fell due and has not been recorded.",
			severity: "low",
			owner: lead("Legal").displayName,
			createdDaysAgo: 13,
			dueDaysAgo: 3,
			suggestionKey: "attestation_overdue:iso_42001:A.2.4",
			steps: [["contain", 12, { containment: "The policy owner confirmed the current policy stays in force until the review meeting." }]],
		},
		{
			key: "ai-literacy",
			source: "manual",
			controlIds: ["A.4.6"],
			riskId: null,
			title: "AI literacy training not completed by the Support team",
			description: "Four Support staff use the support assistant daily without the AI literacy module.",
			severity: "medium",
			owner: lead("Customer Support").displayName,
			createdDaysAgo: 4,
			dueDaysAgo: -25,
			steps: [],
		},
	];
}

/**
 * Applies each step as the workflow would, so the stored finding is what its events say.
 * Steps name who took them (the demo's colleague accounts, colleagues.js): the
 * Compliance officer raises and records each step, and the second Compliance
 * officer judges whether the corrective action worked.
 */
function buildFinding(world, ids, spec, c, links) {
	const id = stableId(world.seed, `finding:${spec.key}`);
	const officers = complianceOfficers(world);
	const recorder = colleagueId(officers.lead);
	const judge = colleagueId(officers.author);
	const createdAt = c.at(spec.createdDaysAgo, 9, 20);
	const row = {
		id,
		databaseConfigId: ids.databaseConfigId,
		source: spec.source,
		framework: spec.controlIds.length ? ISO : "",
		controlIds: spec.controlIds,
		riskId: spec.riskId,
		title: spec.title,
		description: spec.description,
		severity: spec.severity,
		owner: spec.owner,
		dueDate: c.day(spec.dueDaysAgo),
		status: "open",
		containment: "",
		rootCause: "",
		actionPlan: "",
		actionDoneAt: null,
		effectivenessReviewAt: null,
		effectivenessBasis: null,
		effectivenessReason: "",
		acceptanceJustification: "",
		acceptanceApprover: "",
		suggestionKey: spec.suggestionKey ?? null,
		overdueAlertedFor: null,
		createdByUserId: recorder,
		updatedByUserId: recorder,
		createdAt,
		updatedAt: createdAt,
		closedAt: null,
		sourceRecordId: spec.audit ? links.audit : spec.review ? links.review : null,
	};
	const events = [{ id: stableId(world.seed, `finding:${spec.key}:0`), findingId: id, databaseConfigId: ids.databaseConfigId, action: "create", fromStatus: null, toStatus: "open", changed: [], basis: null, actorUserId: recorder, createdAt }];
	spec.steps.forEach(([action, daysAgo, input], i) => {
		const at = c.at(daysAgo, 11 + (i % 5), 5 * i);
		let to = STEP_TO[action];
		if (action === "contain") row.containment = input.containment;
		if (action === "record_root_cause") row.rootCause = input.rootCause;
		if (action === "plan_action") row.actionPlan = input.actionPlan;
		if (action === "complete_action") {
			row.actionDoneAt = at;
			row.effectivenessReviewAt = reviewDateOf(at, input.reviewDays);
			row.effectivenessBasis = null;
			row.effectivenessReason = "";
		}
		if (action === "verify_effectiveness") {
			row.effectivenessBasis = input.basis;
			row.effectivenessReason = input.basis === "manual" ? input.reason : "";
			if (input.basis === "manual" && input.effective === false) to = "action_planned";
		}
		if (action === "close") row.closedAt = at;
		if (action === "accept") {
			row.acceptanceJustification = input.justification;
			row.acceptanceApprover = input.approver;
		}
		events.push({
			id: stableId(world.seed, `finding:${spec.key}:${i + 1}`),
			findingId: id,
			databaseConfigId: ids.databaseConfigId,
			action,
			fromStatus: row.status,
			toStatus: to,
			changed: STEP_CHANGED[action],
			basis: action === "verify_effectiveness" ? input.basis : null,
			actorUserId: action === "verify_effectiveness" ? judge : recorder,
			createdAt: at,
		});
		row.status = to;
		row.updatedAt = at;
		row.updatedByUserId = action === "verify_effectiveness" ? judge : recorder;
	});
	// The overdue alert has been raised for this due date already (findings/overdue.ts), as the daily job would have.
	const dueStatuses = ["open", "contained", "root_cause_recorded", "action_planned"];
	if (dueStatuses.includes(row.status) && row.dueDate.getTime() + DAY <= c.today) row.overdueAlertedFor = row.dueDate;
	return { row, events, spec };
}

// ---------------------------------------------------------------- internal audits

const AUDIT_NOTES = {
	"A.2.2": "AI policy published in the handbook; approved-model list enforced at the proxy.",
	"A.3.2": "Owners named for every control and for 95% of inventory assets.",
	"A.4.2": "Inventory reviewed weekly; register matches the tools seen on the network.",
	"A.5.2": "Impact assessment template used for both customer-facing assistants.",
	"A.6.2.6": "Evaluations paused for six days in the period with no alert raised. Consider alerting on evaluator silence.",
	"A.8.4": "Incident communication tested in the September tabletop exercise.",
	"A.9.2": "Coding-agent guard in block mode since the bypass finding was closed.",
	"A.10.3": "Anthropic key 'old prototype' unused for 90 days and owned by nobody.",
};

function buildAudits(world, ids, c, soa, findingByKey) {
	const people = (dept) => world.people.filter((p) => p.department === dept);
	const iso = CATALOG.find((f) => f.framework === ISO);
	const reportedId = stableId(world.seed, "audit:reported");
	const inProgressId = stableId(world.seed, "audit:in-progress");
	const plannedId = stableId(world.seed, "audit:planned");
	const soaBy = new Map(soa.map((e) => [e.controlId, e]));
	const base = { databaseConfigId: ids.databaseConfigId, framework: ISO, independenceConflicts: [], independenceOverrideReason: "", leadAuditorUserId: null, overdueAlertedFor: null, createdByUserId: null, updatedByUserId: null, startedByUserId: null, reportedByUserId: null };
	const reportedOn = c.day(50);
	const audits = [
		{
			...base,
			id: reportedId,
			title: `ISO/IEC 42001 internal audit ${quarterOf(reportedOn)}`,
			controlIds: [],
			scope: "All Annex A controls of the AI management system, for the production environment.",
			criteria: "ISO/IEC 42001:2023 Annex A, the Statement of Applicability and the AI policy v1.2.",
			plannedDate: reportedOn,
			// Finance's controller: owns no control or finding in scope.
			leadAuditorName: people("Finance")[1].displayName,
			status: "reported",
			summary: "34 controls conform. One minor nonconformity (A.10.3: a stale API key with no owner) raised as a finding; one observation on evaluator monitoring (A.6.2.6). Controls not applicable in the Statement of Applicability, and A.10.4 (applicability not yet decided), were not audited.",
			startedAt: c.at(50, 9),
			reportedAt: c.at(38, 16),
			createdAt: c.at(64, 10),
			updatedAt: c.at(38, 16),
		},
		{
			...base,
			id: inProgressId,
			title: "Deep dive: AI system operation and responsible use",
			controlIds: ["A.6.2.5", "A.6.2.6", "A.6.2.7", "A.6.2.8", "A.9.2", "A.9.3", "A.9.4"],
			scope: "Deployment, monitoring and logging of the LLM applications and coding agents, and how people are told to use them.",
			criteria: "ISO/IEC 42001:2023 A.6.2 and A.9, the coding-agent standard and the approved-model list.",
			plannedDate: c.day(6),
			// A Legal member who owns no control in scope (the controls are Engineering's).
			leadAuditorName: people("Legal")[1].displayName,
			status: "in_progress",
			summary: "",
			startedAt: c.at(5, 9, 30),
			reportedAt: null,
			createdAt: c.at(20, 10),
			updatedAt: c.at(2, 15),
		},
		{
			...base,
			id: plannedId,
			title: `ISO/IEC 42001 internal audit ${quarterOf(c.day(-80))}`,
			controlIds: [],
			scope: "All Annex A controls, ahead of the certification stage 1 audit.",
			criteria: "ISO/IEC 42001:2023 Annex A and the Statement of Applicability.",
			plannedDate: c.day(-80),
			leadAuditorName: people("Finance")[1].displayName,
			status: "planned",
			summary: "",
			startedAt: null,
			reportedAt: null,
			createdAt: c.at(3, 14),
			updatedAt: c.at(3, 14),
		},
	];
	const conclusion = (auditId, controlId, value, note, daysAgo, findingId = null) => ({
		id: stableId(world.seed, `conclusion:${auditId}:${controlId}`),
		auditId,
		databaseConfigId: ids.databaseConfigId,
		controlId,
		conclusion: value,
		note,
		findingId,
		updatedByUserId: null,
		createdAt: c.at(daysAgo, 14),
		updatedAt: c.at(daysAgo, 14),
	});
	const conclusions = [];
	iso.controls.forEach((control, i) => {
		const entry = soaBy.get(control.id);
		const daysAgo = 49 - Math.floor(i / 4);
		if (entry.applicability === "not_applicable") conclusions.push(conclusion(reportedId, control.id, "not_audited", "Not applicable in the Statement of Applicability.", daysAgo));
		else if (entry.applicability === "undecided") conclusions.push(conclusion(reportedId, control.id, "not_audited", "Applicability not yet decided; deferred to the next audit.", daysAgo));
		else if (control.id === "A.10.3") conclusions.push(conclusion(reportedId, control.id, "minor_nc", AUDIT_NOTES[control.id], 39, findingByKey["stale-key"].row.id));
		else if (control.id === "A.6.2.6") conclusions.push(conclusion(reportedId, control.id, "observation", AUDIT_NOTES[control.id], 40));
		else conclusions.push(conclusion(reportedId, control.id, "conforms", AUDIT_NOTES[control.id] ?? "", daysAgo));
	});
	conclusions.push(conclusion(inProgressId, "A.6.2.5", "conforms", "Deployment checklist used for the last three releases of the support assistant.", 4));
	conclusions.push(conclusion(inProgressId, "A.6.2.8", "conforms", "Event logs kept for 365 days; audit log retained indefinitely.", 3));
	conclusions.push(conclusion(inProgressId, "A.9.2", "conforms", "Guard in block mode; no bypassed session in the last 30 days.", 2));
	return { audits, conclusions, ids: { reported: reportedId, inProgress: inProgressId, planned: plannedId } };
}

// ---------------------------------------------------------------- management reviews

function buildReviews(world, ids, c, findingByKey) {
	const lead = (dept) => world.people.find((p) => p.department === dept);
	const signedId = stableId(world.seed, "review:signed-off");
	const draftId = stableId(world.seed, "review:draft");
	const meeting = c.day(15);
	const base = { databaseConfigId: ids.databaseConfigId, attendeeUserIds: [], createdByUserId: null, updatedByUserId: null, heldByUserId: null, signedOffByUserId: null };
	const attendees = ["Engineering", "Legal", "Finance", "Data Science", "Customer Support"].map((d) => `${lead(d).displayName} (${d})`);
	const signed = {
		...base,
		id: signedId,
		title: `AI management review ${quarterOf(meeting)}`,
		periodFrom: c.day(112),
		periodTo: c.day(22),
		meetingDate: meeting,
		externalAttendees: attendees,
		status: "signed_off",
		issuesChanges: "EU AI Act transparency duties now apply to the support assistant. Coding agents became the largest AI spend line. A second customer-facing assistant is planned for Q1.",
		interestedParties: "Two enterprise customers asked for the Statement of Applicability in security reviews. The works council asked how coding-agent activity is monitored.",
		improvementOpportunities: "Alert on evaluator silence; extend the AIMS to the invoice-extractor pilot; give Support an approved alternative to consumer chatbots.",
		heldAt: c.at(15, 16),
		signedOffAt: c.at(12, 10),
		inputPack: null,
		inputPackGeneratedAt: c.at(12, 10),
		createdAt: c.at(30, 9),
		updatedAt: c.at(12, 10),
	};
	const draft = {
		...base,
		id: draftId,
		title: `AI management review ${quarterOf(c.day(-67))}`,
		periodFrom: c.day(21),
		periodTo: c.day(-60),
		meetingDate: c.day(-67),
		externalAttendees: attendees.slice(0, 3),
		status: "draft",
		issuesChanges: "",
		interestedParties: "",
		improvementOpportunities: "",
		heldAt: null,
		signedOffAt: null,
		inputPack: null,
		inputPackGeneratedAt: null,
		createdAt: c.at(9, 11),
		updatedAt: c.at(9, 11),
	};
	const action = (reviewId, key, category, description, owner, dueDaysAgo, status, createdDaysAgo, completedDaysAgo = null, findingId = null) => ({
		id: stableId(world.seed, `review-action:${key}`),
		reviewId,
		databaseConfigId: ids.databaseConfigId,
		category,
		description,
		owner,
		dueDate: c.day(dueDaysAgo),
		status,
		findingId,
		completedAt: completedDaysAgo === null ? null : c.at(completedDaysAgo, 15),
		createdByUserId: null,
		updatedByUserId: null,
		createdAt: c.at(createdDaysAgo, 16),
		updatedAt: c.at(completedDaysAgo ?? createdDaysAgo, 16),
	});
	const actions = [
		action(signedId, "evaluator-alert", "improvement", "Alert the governance channel when evaluations stop running.", lead("Engineering").displayName, -20, "in_progress", 15, null, findingByKey["review-evaluator-alerting"].row.id),
		action(signedId, "literacy", "resources", "Fund the AI literacy module for Customer Support.", lead("Customer Support").displayName, -25, "open", 15),
		action(signedId, "scope", "aims_change", "Bring the invoice-extractor pilot into the AIMS scope.", lead("Finance").displayName, 5, "done", 15, 5),
		action(signedId, "permissions", "improvement", "Re-baseline the coding-agent permission policy after the bypass finding.", lead("Engineering").displayName, 8, "done", 15, 10),
		action(signedId, "eu-ai-act", "other", "Check the AI policy against the EU AI Act timeline for general-purpose AI.", lead("Legal").displayName, 2, "open", 15),
		action(signedId, "vendor-pilot", "improvement", "Trial a second model vendor for contract review.", lead("Legal").displayName, 10, "cancelled", 15, 9),
		action(draftId, "carry-literacy", "resources", "Report on the AI literacy module's completion.", lead("Customer Support").displayName, -60, "open", 9),
	];
	return { reviews: [signed, draft], actions, ids: { signedOff: signedId, draft: draftId } };
}

// ---------------------------------------------------------------- the input pack

/**
 * The management review's input pack, as management-system/input-pack.ts
 * buildInputPack builds it from what the platform held when the review was
 * signed off. A test feeds the same sources to the real builder and expects
 * the same pack.
 */
function inputPackSources(review, data, c) {
	const at = review.signedOffAt;
	const from = dayKey(review.periodFrom.getTime());
	const to = dayKey(review.periodTo.getTime());
	const yesterday = startOfDay(at.getTime()) - DAY;
	const rangeTo = Math.min(review.periodTo.getTime(), yesterday);
	const historyRange = review.periodFrom.getTime() > rangeTo ? null : { from, to: dayKey(rangeTo) };
	const days = [];
	if (historyRange) for (let t = review.periodFrom.getTime(); t <= rangeTo; t += DAY) days.push(dayKey(t));
	const recorded = new Map();
	for (const s of data.snapshots) recorded.set(`${s.framework}\u0000${s.controlId}\u0000${dayKey(s.day.getTime())}`, s.status);
	const history = CATALOG.map((f) => ({
		framework: f.framework,
		controls: f.controls.map((control) => {
			const summary = { days: days.length, recorded: 0, notRecorded: 0, met: 0, gap: 0, noEvidence: 0, notApplicable: 0, metPercent: 0, firstGap: null, lastGap: null };
			for (const day of days) {
				const status = recorded.get(`${f.framework}\u0000${control.id}\u0000${day}`);
				if (!status) {
					summary.notRecorded += 1;
					continue;
				}
				summary.recorded += 1;
				if (status === "met") summary.met += 1;
				else if (status === "no_evidence") summary.noEvidence += 1;
				else if (status === "not_applicable") summary.notApplicable += 1;
				else {
					summary.gap += 1;
					summary.firstGap ??= day;
					summary.lastGap = day;
				}
			}
			summary.metPercent = summary.days ? Math.floor((summary.met / summary.days) * 100) : 0;
			return { controlId: control.id, summary };
		}),
	}));
	const end = review.periodTo.getTime() + DAY;
	const findings = data.findings
		.filter((f) => f.row.createdAt.getTime() < end)
		.map((f) => ({
			id: f.row.id,
			source: f.row.source,
			dueDate: dayKey(f.row.dueDate.getTime()),
			createdAt: f.row.createdAt.toISOString(),
			// What the finding's steps were when the pack was generated.
			events: f.events.filter((e) => e.createdAt <= at).map((e) => ({ id: e.id, action: e.action, fromStatus: e.fromStatus, toStatus: e.toStatus, changed: e.changed, basis: e.basis, actorUserId: e.actorUserId, at: e.createdAt.toISOString() })),
		}));
	const audits = data.audits
		.filter((a) => a.createdAt <= at)
		.map((a) => {
			// Its status and conclusions as they stood at sign-off.
			const status = a.reportedAt && a.reportedAt <= at ? "reported" : a.startedAt && a.startedAt <= at ? "in_progress" : "planned";
			return {
				id: a.id,
				framework: a.framework,
				plannedDate: dayKey(a.plannedDate.getTime()),
				status,
				reportedAt: status === "reported" ? a.reportedAt.toISOString() : null,
				conclusions: data.conclusions.filter((x) => x.auditId === a.id && x.createdAt <= at).map((x) => ({ conclusion: x.conclusion })),
			};
		});
	const start = review.periodFrom.getTime();
	const inPeriod = (d) => d && d.getTime() >= start && d.getTime() < end;
	const risks = {
		addedIds: data.risks.filter((r) => inPeriod(r.createdAt)).map((r) => r.id),
		updates: data.audit.filter((e) => e.action === "risk.update" && e.outcome === "success" && inPeriod(e.createdAt) && e.targetId).map((e) => ({ riskId: e.targetId, metadata: e.metadata })),
	};
	const inventory = {
		assets: data.inventory.map((r) => ({ status: r.statusOverride === "retired" ? "retired" : "active", firstSeen: null, record: { decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null, detectedAt: r.detectedAt ? r.detectedAt.toISOString() : null } })),
		unowned: data.inventory.filter((r) => !r.owner).length,
		lapsedDecisions: 0,
	};
	const soa = {
		changes: data.audit
			.filter((e) => e.action === "controls.soa.update" && e.outcome === "success" && inPeriod(e.createdAt))
			.map((e) => ({ framework: e.metadata.framework, controlId: e.metadata.controlId, from: e.metadata.previousApplicability, to: e.metadata.applicability, at: e.createdAt.toISOString() })),
		entries: data.soa
			.filter((e) => e.applicability !== "not_applicable")
			.map((e) => ({ framework: e.framework, controlId: e.controlId, reviewDueAt: e.lastReviewedAt && e.lastReviewedAt <= at ? new Date(e.lastReviewedAt.getTime() + e.reviewCadenceDays * DAY).toISOString() : null })),
	};
	return { period: { from, to }, historyRange, history, previousReview: null, findings, audits, risks, inventory, soa, failed: [] };
}

const INPUT_PACK_MAX_IDS = 50;
const INPUT_PACK_TOP_GAPS = 5;
const FINDING_SOURCES = ["control_gap", "attestation_overdue", "internal_audit", "management_review", "manual", "external_audit"];
const DUE_STATUSES = ["open", "contained", "root_cause_recorded", "action_planned"];
const CONCLUSIONS = ["conforms", "minor_nc", "major_nc", "observation", "not_audited"];

function inPeriodIso(value, from, to) {
	if (!value) return false;
	const t = Date.parse(value.length === 10 ? `${value}T00:00:00.000Z` : value);
	return Number.isFinite(t) && t >= Date.parse(`${from}T00:00:00.000Z`) && t < Date.parse(`${to}T00:00:00.000Z`) + DAY;
}

function statusAt(finding, moment) {
	if (Date.parse(finding.createdAt) >= moment) return null;
	let status = null;
	for (const e of [...finding.events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
		if (Date.parse(e.at) >= moment) break;
		status = e.toStatus;
	}
	return status ?? "open";
}

/** buildInputPack (management-system/input-pack.ts), for the sources above. */
function buildInputPack(sources, now) {
	const { from, to } = sources.period;
	const frameworks = sources.history
		.map((h) => {
			let days = 0;
			let met = 0;
			let gap = 0;
			let notRecorded = 0;
			for (const x of h.controls) {
				days += x.summary.days;
				met += x.summary.met;
				gap += x.summary.gap;
				notRecorded += x.summary.notRecorded;
			}
			const topGaps = h.controls
				.filter((x) => x.summary.gap > 0)
				.sort((a, b) => b.summary.gap - a.summary.gap || a.controlId.localeCompare(b.controlId))
				.slice(0, INPUT_PACK_TOP_GAPS)
				.map((x) => ({ controlId: x.controlId, gapDays: x.summary.gap }));
			return { framework: h.framework, controls: h.controls.length, metPercent: days ? Math.floor((met * 100) / days) : 0, gapDays: gap, notRecordedDays: notRecorded, recorded: days - notRecorded, topGaps };
		})
		.filter((f) => f.recorded > 0)
		.map(({ recorded: _recorded, ...f }) => f);

	const start = Date.parse(`${from}T00:00:00.000Z`);
	const end = Date.parse(`${to}T00:00:00.000Z`) + DAY;
	const summary = { opened: 0, closed: 0, openAtEnd: 0, acceptedAtEnd: 0, overdueAtEnd: 0 };
	const openedBySource = {};
	const effectiveness = { fromHistory: 0, manualEffective: 0, notEffective: 0 };
	const overdueIds = [];
	for (const f of [...sources.findings].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
		const atEnd = statusAt(f, end);
		if (!atEnd || statusAt(f, start) === "closed") continue;
		const openedInPeriod = Date.parse(f.createdAt) >= start;
		const live = atEnd !== "closed" && atEnd !== "accepted";
		const overdueAtEnd = live && DUE_STATUSES.includes(atEnd) && f.dueDate < to;
		if (openedInPeriod) summary.opened += 1;
		if (f.events.some((e) => e.toStatus === "closed" && Date.parse(e.at) >= start && Date.parse(e.at) < end)) summary.closed += 1;
		if (live) summary.openAtEnd += 1;
		if (atEnd === "accepted") summary.acceptedAtEnd += 1;
		if (overdueAtEnd) {
			summary.overdueAtEnd += 1;
			overdueIds.push(f.id);
		}
		if (openedInPeriod && FINDING_SOURCES.includes(f.source)) openedBySource[f.source] = (openedBySource[f.source] ?? 0) + 1;
		for (const e of f.events.filter((x) => Date.parse(x.at) < end)) {
			if (e.action !== "verify_effectiveness" || !inPeriodIso(e.at, from, to)) continue;
			if (e.basis === "history") effectiveness.fromHistory += 1;
			else if (e.toStatus === "action_planned") effectiveness.notEffective += 1;
			else effectiveness.manualEffective += 1;
		}
	}

	const emptyCounts = () => Object.fromEntries(CONCLUSIONS.map((x) => [x, 0]));
	const relevant = sources.audits.filter((a) => inPeriodIso(a.plannedDate, from, to) || inPeriodIso(a.reportedAt, from, to));
	const conclusions = emptyCounts();
	let reported = 0;
	const auditRows = [...relevant]
		.sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || a.id.localeCompare(b.id))
		.map((a) => {
			const counts = emptyCounts();
			for (const x of a.conclusions) counts[x.conclusion] += 1;
			if (a.status === "reported" && inPeriodIso(a.reportedAt, from, to)) {
				reported += 1;
				for (const k of CONCLUSIONS) conclusions[k] += counts[k];
			}
			return { id: a.id, framework: a.framework, plannedDate: a.plannedDate, status: a.status, reportedAt: a.reportedAt, conclusions: counts };
		});

	const raised = new Set();
	const lowered = new Set();
	const treated = new Set();
	for (const u of sources.risks.updates) {
		const before = typeof u.metadata.previousScore === "number" ? u.metadata.previousScore : null;
		const after = typeof u.metadata.score === "number" ? u.metadata.score : null;
		if (before !== null && after !== null && before !== after) (after > before ? raised : lowered).add(u.riskId);
		const status = typeof u.metadata.status === "string" ? u.metadata.status : "";
		const previous = typeof u.metadata.previousStatus === "string" ? u.metadata.previousStatus : "";
		const changed = Array.isArray(u.metadata.changed) ? u.metadata.changed : [];
		if ((status && status !== previous && ["treating", "closed", "accepted"].includes(status)) || changed.includes("treatment")) treated.add(u.riskId);
	}
	const changedIds = Array.from(new Set([...raised, ...lowered])).sort();

	let firstSeen = 0;
	let retired = 0;
	for (const a of sources.inventory.assets) {
		if (inPeriodIso(a.firstSeen ?? a.record?.detectedAt ?? null, from, to)) firstSeen += 1;
		if (a.status === "retired" && inPeriodIso(a.record?.decidedAt ?? null, from, to)) retired += 1;
	}

	const byControl = new Map();
	for (const x of sources.soa.changes) {
		const key = `${x.framework}\u0000${x.controlId}`;
		const seen = byControl.get(key);
		if (!seen) byControl.set(key, { framework: x.framework, controlId: x.controlId, from: x.from, to: x.to, first: x.at, last: x.at });
		else {
			if (x.at < seen.first) Object.assign(seen, { from: x.from, first: x.at });
			if (x.at >= seen.last) Object.assign(seen, { to: x.to, last: x.at });
		}
	}
	const soaChanges = Array.from(byControl.values())
		.filter((x) => x.from !== x.to)
		.sort((a, b) => a.framework.localeCompare(b.framework) || a.controlId.localeCompare(b.controlId))
		.map(({ framework, controlId, from: f, to: t }) => ({ framework, controlId, from: f, to: t }));
	const overdue = sources.soa.entries
		.filter((e) => e.reviewDueAt && Date.parse(e.reviewDueAt) < now.getTime())
		.sort((a, b) => (a.reviewDueAt ?? "").localeCompare(b.reviewDueAt ?? ""))
		.map((e) => ({ framework: e.framework, controlId: e.controlId, dueAt: e.reviewDueAt }));

	return {
		version: 1,
		generatedAt: now.toISOString(),
		period: { from, to },
		unavailable: [],
		previousReview: null,
		controls: { range: sources.historyRange, frameworks },
		findings: {
			opened: summary.opened,
			closed: summary.closed,
			openAtEnd: summary.openAtEnd,
			overdueAtEnd: summary.overdueAtEnd,
			acceptedAtEnd: summary.acceptedAtEnd,
			openedBySource,
			effectiveness,
			overdueIds: overdueIds.slice(0, INPUT_PACK_MAX_IDS),
		},
		audits: { planned: relevant.filter((a) => inPeriodIso(a.plannedDate, from, to)).length, reported, conclusions, audits: auditRows.slice(0, INPUT_PACK_MAX_IDS) },
		risks: {
			added: sources.risks.addedIds.length,
			scoreChanged: changedIds.length,
			scoreRaised: raised.size,
			scoreLowered: lowered.size,
			treated: treated.size,
			addedIds: [...sources.risks.addedIds].sort().slice(0, INPUT_PACK_MAX_IDS),
			changedIds: changedIds.slice(0, INPUT_PACK_MAX_IDS),
			treatedIds: Array.from(treated).sort().slice(0, INPUT_PACK_MAX_IDS),
		},
		inventory: { firstSeen, retired, unowned: sources.inventory.unowned, lapsedDecisions: sources.inventory.lapsedDecisions },
		soa: { applicabilityChanged: soaChanges.length, changes: soaChanges.slice(0, INPUT_PACK_MAX_IDS), reviewsOverdue: overdue.length, overdue: overdue.slice(0, INPUT_PACK_MAX_IDS) },
	};
}

// ---------------------------------------------------------------- audit log and alerts

/** The audit records the programme's changes left (the routes write the same actions and metadata). */
function buildAuditEvents(world, ids, c, soa, risks) {
	const lead = (dept) => world.people.find((p) => p.department === dept);
	const event = (key, daysAgo, hour, action, targetType, targetId, metadata, person) => ({
		id: stableId(world.seed, `audit:${key}`),
		organisationId: ids.organisationId,
		databaseConfigId: ids.databaseConfigId,
		category: "change",
		action,
		outcome: "success",
		actorType: "user",
		actorEmail: person.email,
		targetType,
		targetId,
		metadata: { tenantId: ids.databaseConfigId, ...metadata },
		createdAt: c.at(daysAgo, hour),
	});
	const out = [];
	for (const e of soa.filter((x) => x.applicability === "not_applicable")) {
		out.push(
			event(`soa:${e.controlId}`, SOA_COMPLETED_DAYS_AGO, 14, "controls.soa.update", "control_applicability", `${ISO}/${e.controlId}`, {
				framework: ISO,
				controlId: e.controlId,
				changed: "applicability,justification,owner,evidenceRef,lastReviewedAt,reviewedBy",
				applicability: "not_applicable",
				previousApplicability: "undecided",
				hasOwner: true,
				hasEvidenceRef: true,
				reviewCadenceDays: e.reviewCadenceDays,
				lastReviewedAt: e.lastReviewedAt.toISOString(),
			}, lead("Legal"))
		);
	}
	const riskUpdate = (title, daysAgo, before, after) => {
		const r = risks.find((x) => x.title === title);
		if (!r) return;
		out.push(
			event(`risk:${r.id}:${daysAgo}`, daysAgo, 11, "risk.update", "ai_risk", r.id, {
				changed: after.changed,
				category: r.category,
				likelihood: after.likelihood,
				impact: r.impact,
				score: after.likelihood * r.impact,
				status: after.status,
				treatment: after.treatment,
				previousStatus: before.status,
				previousScore: before.likelihood * r.impact,
			}, lead("Legal"))
		);
	};
	riskUpdate("Agents with write access to production databases", 97, { status: "open", likelihood: 4 }, { status: "treating", likelihood: 2, treatment: "mitigate", changed: ["likelihood", "status", "treatment", "treatmentPlan"] });
	riskUpdate("Customer data pasted into consumer chatbots", 70, { status: "open", likelihood: 5 }, { status: "treating", likelihood: 4, treatment: "mitigate", changed: ["likelihood", "status", "treatment", "treatmentPlan"] });
	riskUpdate("Coding-agent spend outpacing budget", 40, { status: "open", likelihood: 4 }, { status: "accepted", likelihood: 4, treatment: "accept", changed: ["status", "treatment"] });
	return out;
}

function buildAlerts(world, ids, c, findings, audits) {
	const out = [];
	const overdue = findings.filter((f) => f.row.overdueAlertedFor);
	for (const f of overdue) {
		const due = dayKey(f.row.dueDate.getTime());
		out.push({
			id: stableId(world.seed, `alert:finding-overdue:${f.row.id}`),
			organisationId: ids.organisationId,
			projectId: ids.projectId,
			databaseConfigId: ids.databaseConfigId,
			kind: "finding.overdue",
			severity: f.row.severity === "critical" || f.row.severity === "high" ? "critical" : "warning",
			// As findings/overdue.ts words it (FINDING_ALERT_OVERDUE_TITLE / _BODY).
			title: `${f.row.severity[0].toUpperCase()}${f.row.severity.slice(1)} finding overdue (${f.row.controlIds.slice(0, 5).join(", ")})`,
			body: `Its corrective action was due on ${due} and the finding is still ${f.row.status.replace(/_/g, " ")}.`,
			link: `/compliance/findings?finding=${f.row.id}`,
			dedupeKey: `finding:overdue:${f.row.id}:${due}`,
			openKey: `finding:overdue:${f.row.id}:${due}`,
			attributes: { severity: f.row.severity, status: f.row.status, dueDate: due, framework: f.row.framework, controls: f.row.controlIds.length },
			status: "firing",
			occurrences: 1,
			firedAt: c.at(Math.max(0, Math.round((c.today - f.row.dueDate.getTime()) / DAY) - 1), 0, 36),
			lastSeenAt: c.at(Math.max(0, Math.round((c.today - f.row.dueDate.getTime()) / DAY) - 1), 0, 36),
			resolvedAt: null,
			acknowledgedAt: null,
			acknowledgedByEmail: null,
		});
	}
	void audits;
	return out;
}

/**
 * One evidence package generated after the management review, so the
 * Evidence panel has history. Synthetic like everything else here: its
 * manifest hash matches no real package, so the public verify page can never
 * report it as one this server produced. It names the deployment's signing
 * key only when one is configured, as a real package would.
 */
function buildEvidencePackages(world, ids, c, signerKeyId) {
	const id = `evp_${createHash("sha256").update(`${world.seed}:evidence-package`).digest("hex").slice(0, 32)}`;
	return [
		{
			id,
			databaseConfigId: ids.databaseConfigId,
			organisationId: ids.organisationId,
			framework: ISO,
			periodFrom: c.day(112),
			periodTo: c.day(12),
			manifestSha256: createHash("sha256").update(`${world.seed}:demo-manifest:${id}`).digest("hex"),
			signed: !!signerKeyId,
			signerKeyId: signerKeyId || null,
			// What a package's manifest lists today (every file but the manifest).
			fileCount: 22,
			generatedByUserId: null,
			createdAt: c.at(11, 14, 12),
		},
	];
}

// ---------------------------------------------------------------- everything

/**
 * @param world   buildWorld()
 * @param ids     the demo ids (seed.js demoIds)
 * @param now     ms
 * @param context { risks, inventory, audit }: the rows postgres.js builds, so findings can link risks and the input pack can count them
 * @param options { signerKeyId?: string | null }
 */
function buildCompliance(world, ids, now, context, options = {}) {
	const c = clock(now);
	const soa = buildSoa(world, ids, c);
	// SHIELD: NIST AI RMF statement — its own rows, so the ISO/IEC 42001 programme reads as before.
	const nistSoa = buildNistSoa(world, ids, c);
	const snapshots = buildSnapshots(world, ids, [...soa, ...nistSoa], c);
	const auditIds = { audit: stableId(world.seed, "audit:reported"), review: stableId(world.seed, "review:signed-off") };
	const findingList = findingSpecs(world, context.risks).map((spec) => buildFinding(world, ids, spec, c, auditIds));
	const findingByKey = Object.fromEntries(findingList.map((f) => [f.spec.key, f]));
	const { audits, conclusions } = buildAudits(world, ids, c, soa, findingByKey);
	const { reviews, actions } = buildReviews(world, ids, c, findingByKey);
	const audit = buildAuditEvents(world, ids, c, soa, context.risks);
	const signed = reviews.find((r) => r.status === "signed_off");
	const sources = inputPackSources(signed, { snapshots, findings: findingList, audits, conclusions, risks: context.risks, audit: [...context.audit, ...audit], inventory: context.inventory, soa }, c);
	signed.inputPack = buildInputPack(sources, signed.signedOffAt);
	return {
		soa,
		nistSoa,
		snapshots,
		findings: findingList.map((f) => f.row),
		findingEvents: findingList.flatMap((f) => f.events),
		settings: { databaseConfigId: ids.databaseConfigId, reviewIntervalMonths: 3, auditFrequencyMonths: 12, reviewOverdueAlertedFor: null, updatedByUserId: null, createdAt: c.at(SOA_COMPLETED_DAYS_AGO, 10), updatedAt: c.at(30, 9) },
		audits,
		conclusions,
		reviews,
		reviewActions: actions,
		evidencePackages: buildEvidencePackages(world, ids, c, options.signerKeyId),
		audit,
		alerts: buildAlerts(world, ids, c, findingList, audits),
		inputPackSources: sources,
	};
}

module.exports = {
	buildCompliance,
	buildInputPack,
	checkStatusOn,
	CATALOG,
	EPISODES,
	HISTORY_DAYS,
	NOT_RECORDED_DAYS,
	NOT_APPLICABLE,
	NIST_NOT_APPLICABLE,
	SOA_COMPLETED_DAYS_AGO,
	stableId,
};
