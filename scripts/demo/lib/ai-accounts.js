// SHIELD: AI account identity — which account each demo person's AI coding
// tool is signed in to. People holding a company seat are on Northwind's
// Claude Team, ChatGPT Team workspace, Cursor Business team or Copilot
// Business; the rest pay for a personal plan of their own (Claude Max,
// ChatGPT Plus, Cursor Pro, Copilot Pro) — the same people the usage marks as
// personal plans (world.js planFor). One contractor is signed in to their
// agency's Claude Team: another organisation's account.
//
// Stored as the platform stores them (lib/platform/ai-accounts/ingest.ts):
// company emails in full, personal ones masked with a hash; nothing is kept in
// full that could be revealed, so the demo has nothing to reveal.

const { createHash } = require("node:crypto");
const { COMPANY, seatHolders } = require("./world");
const { DAY, HOUR } = require("./telemetry");

/** Northwind's own vendor organisations, as an administrator approved them. */
const DEMO_ORGS = {
	anthropic: "5b1f0c2e-7a4d-4e8b-9c1a-3d2e4f5a6b70",
	agencyAnthropic: "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b",
	chatgpt: "nwd-chatgpt-team-workspace",
	cursorTeam: "424242",
};

const PERSONAL_DOMAIN = "personal-mail.example";
/** The collector's account reader rolled out this many days ago; nothing was read before. */
const FIRST_ACCOUNT_READING_DAYS_AGO = 12;
const MASK = "•••";

const sha = (value) => createHash("sha256").update(value).digest("hex");
const maskEmail = (email) => `${email[0]}${MASK}${email.slice(email.lastIndexOf("@"))}`;

function settingsFor(ids) {
	return {
		id: "demo_ai_account_settings",
		organisationId: ids.organisationId,
		captureEmails: true,
		storePersonalEmails: false,
		anthropicOrgIds: [DEMO_ORGS.anthropic],
		chatgptWorkspaceIds: [DEMO_ORGS.chatgpt],
		cursorTeamIds: [DEMO_ORGS.cursorTeam],
		emailDomains: [COMPANY.domain],
	};
}

const VENDOR_OF = { "claude-code": "anthropic", codex: "openai", cursor: "cursor", copilot: "github" };
const COMPANY_PLAN = { "claude-code": "claude_team", codex: "team", cursor: "business", copilot: "business" };
const PERSONAL_PLAN = { "claude-code": "claude_max", codex: "plus", cursor: "pro", copilot: "pro" };
const COMPANY_ORG = { "claude-code": DEMO_ORGS.anthropic, codex: DEMO_ORGS.chatgpt, cursor: DEMO_ORGS.cursorTeam, copilot: "" };
const SOURCE = { "claude-code": "~/.claude.json", codex: "~/.codex/auth.json", cursor: "~/Library/Application Support/Cursor/User/globalStorage/state.vscdb", copilot: "~/.config/github-copilot/apps.json" };

/** The demo's readings, built without a database so they can be tested. */
function buildAiAccounts(world, ids, now) {
	const at = (msAgo) => new Date(now - msAgo);
	const identities = [];
	const coders = world.people.filter((p) => p.coder && p.codingClient);
	let contractorPlaced = false;
	for (const person of coders) {
		const tool = person.codingClient.tool;
		const vendor = VENDOR_OF[tool];
		if (!vendor) continue;
		const sub = world.subscriptions.find((s) => s.vendor === vendor);
		// Codex signs in with ChatGPT. Everyone is on the ChatGPT Team workspace's
		// list, but every other Codex user signed in with a ChatGPT Plus of their own.
		const seated = sub ? seatHolders(world, sub, { recorded: false }).includes(person) && !(tool === "codex" && person.index % 2 === 0) : false;
		// The first seated Claude Code user is the agency contractor.
		const contractor = !contractorPlaced && seated && tool === "claude-code" && person.index % 2 === 1;
		if (contractor) contractorPlaced = true;

		const kind = contractor ? "other_org" : seated ? "company" : "personal";
		const local = person.email.slice(0, person.email.indexOf("@"));
		const email = kind === "personal" ? `${local}@${PERSONAL_DOMAIN}` : kind === "other_org" ? `${local}@agency.example` : person.email;
		const login = tool === "copilot" ? local.replace(/\./g, "-") : "";
		const identifier = login || email;
		const hash = sha(`${world.seed}:ai-account:${identifier}`).slice(0, 32);
		const company = kind === "company";
		const first = at((FIRST_ACCOUNT_READING_DAYS_AGO - (person.index % 10)) * DAY);
		const last = at((person.index % 5) * HOUR + HOUR);
		identities.push({
			id: `demo_ai_account_${person.index}`,
			databaseConfigId: ids.databaseConfigId,
			collectorId: `demo_device_${person.index}`,
			userName: person.userName,
			hostName: person.hostName,
			tool,
			accountKey: hash,
			authMode: "account",
			planTier: kind === "other_org" ? "claude_team" : company ? COMPANY_PLAN[tool] : PERSONAL_PLAN[tool],
			billingType: tool === "claude-code" ? "stripe_subscription" : "",
			vendorOrgId: kind === "other_org" ? DEMO_ORGS.agencyAnthropic : company ? COMPANY_ORG[tool] : "",
			vendorOrgName: company && tool !== "copilot" ? COMPANY.name : "",
			identifierKind: login ? "login" : "email",
			emailDomain: login ? "" : email.slice(email.indexOf("@") + 1),
			identifierMasked: login ? `${login[0]}${MASK}` : maskEmail(email),
			identifierHash: hash,
			// Company work identities are kept in full by the app, encrypted; the
			// demo keeps none in full, so nothing here can be revealed.
			identifierFull: null,
			identifierStored: "masked",
			keyHintHashes: [],
			accountKind: kind,
			kindReason: kind === "personal" ? (tool === "copilot" ? "no_company_seat" : "personal_plan") : kind === "other_org" ? "other_org" : tool === "copilot" ? "company_seat" : "approved_org",
			source: SOURCE[tool],
			readerVersion: 1,
			malformed: false,
			firstSeenAt: first,
			lastSeenAt: last,
			alertedAt: kind === "company" ? null : first,
		});
	}
	return { settings: settingsFor(ids), identities };
}

module.exports = { buildAiAccounts, DEMO_ORGS, PERSONAL_DOMAIN, FIRST_ACCOUNT_READING_DAYS_AGO };
