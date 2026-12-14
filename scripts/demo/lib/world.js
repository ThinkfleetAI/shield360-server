// The fictional company the demo shows: Northwind Demo Co.
//
// Everyone and everything here is invented. People are built from neutral
// first and last name lists; email addresses use the reserved .example domain
// (RFC 2606), so none of them can reach a real mailbox; repositories, apps and
// hosts are made-up names. No real customer, employee or person appears.

const { createRng } = require("./random");

const COMPANY = {
	name: "Northwind Demo Co",
	slug: "northwind-demo",
	domain: "northwind-demo.example",
	projectName: "Northwind Production",
	projectSlug: "northwind-production",
	environment: "production",
};

const FIRST = [
	"Ava", "Ben", "Chloe", "Dev", "Elif", "Finn", "Grace", "Hugo", "Isla", "Jonah",
	"Kira", "Leo", "Maya", "Nico", "Omar", "Priya", "Quinn", "Rosa", "Sam", "Tara",
	"Uma", "Victor", "Wren", "Xavi", "Yara", "Zane", "Alma", "Bruno", "Cleo", "Dara",
	"Emil", "Freya", "Gil", "Hana", "Ivo", "Juno", "Kai", "Lena",
];
const LAST = [
	"Ashdown", "Brightwater", "Carrow", "Dunmore", "Ellery", "Fairbank", "Glenholm",
	"Hartwell", "Ivesdale", "Juniper", "Kestrel", "Larkspur", "Merriweather",
	"Northcott", "Oakhurst", "Pendry", "Quillon", "Rookwood", "Silverton", "Thistle",
	"Underhill", "Vantage", "Whitlow", "Yarrowby", "Zellwood",
];

/** Departments, how many people each has, and how they use AI. */
const DEPARTMENTS = [
	{ name: "Engineering", size: 14, titles: ["Software Engineer", "Senior Software Engineer", "Staff Engineer", "Engineering Manager"], coder: true },
	{ name: "Data Science", size: 5, titles: ["Data Scientist", "ML Engineer"], coder: true },
	{ name: "Product", size: 4, titles: ["Product Manager", "Product Designer"] },
	{ name: "Marketing", size: 4, titles: ["Content Marketer", "Growth Marketer"] },
	{ name: "Sales", size: 5, titles: ["Account Executive", "Sales Engineer"] },
	{ name: "Customer Support", size: 4, titles: ["Support Specialist", "Support Lead"] },
	{ name: "Finance", size: 2, titles: ["Financial Analyst", "Controller"] },
	{ name: "Legal", size: 2, titles: ["Counsel", "Paralegal"] },
];

/** Repositories the engineers work in. */
const REPOSITORIES = [
	"https://git.northwind-demo.example/platform/orders-api",
	"https://git.northwind-demo.example/platform/web-storefront",
	"https://git.northwind-demo.example/platform/inventory-sync",
	"https://git.northwind-demo.example/data/forecasting-models",
	"https://git.northwind-demo.example/data/warehouse-etl",
	"https://git.northwind-demo.example/infra/terraform-live",
];

/** Models, with list prices per million tokens (input, output) for the demo's price rows. */
const MODELS = {
	"gpt-4o": { provider: "openai", input: 2.5, output: 10 },
	"gpt-4o-mini": { provider: "openai", input: 0.15, output: 0.6 },
	"gpt-4.1": { provider: "openai", input: 2, output: 8 },
	"o4-mini": { provider: "openai", input: 1.1, output: 4.4 },
	"claude-sonnet-4-5": { provider: "anthropic", input: 3, output: 15 },
	"claude-haiku-4-5": { provider: "anthropic", input: 1, output: 5 },
	"claude-opus-4-1": { provider: "anthropic", input: 15, output: 75 },
	"gemini-2.5-flash": { provider: "google", input: 0.3, output: 2.5 },
	"gemini-2.5-pro": { provider: "google", input: 1.25, output: 10 },
	"text-embedding-3-small": { provider: "openai", input: 0.02, output: 0 },
};

/** Applications Northwind built on LLMs, instrumented with the Shield360 SDK. */
const APPLICATIONS = [
	{ service: "support-assistant", department: "Customer Support", models: [["gpt-4o-mini", 7], ["claude-haiku-4-5", 3]], perDay: 220, inTokens: [600, 2400], outTokens: [80, 400], language: "python" },
	{ service: "contract-reviewer", department: "Legal", models: [["claude-sonnet-4-5", 9], ["claude-opus-4-1", 1]], perDay: 35, inTokens: [6000, 24000], outTokens: [500, 2500], language: "python" },
	{ service: "sales-email-drafter", department: "Sales", models: [["gpt-4o", 8], ["gpt-4o-mini", 2]], perDay: 90, inTokens: [400, 1500], outTokens: [200, 700], language: "typescript" },
	{ service: "analytics-copilot", department: "Data Science", models: [["gpt-4.1", 6], ["o4-mini", 4]], perDay: 70, inTokens: [1500, 8000], outTokens: [300, 1800], language: "python" },
	{ service: "internal-search", department: "Engineering", models: [["gpt-4o-mini", 6], ["text-embedding-3-small", 4]], perDay: 160, inTokens: [300, 3000], outTokens: [0, 500], language: "typescript" },
	{ service: "invoice-extractor", department: "Finance", models: [["gemini-2.5-flash", 8], ["gemini-2.5-pro", 2]], perDay: 45, inTokens: [2000, 9000], outTokens: [200, 900], language: "python" },
];

/** Coding agents the engineers use, with their models and how they are paid for. */
const CODING_CLIENTS = [
	{ client: "claude-code", tool: "claude-code", vendor: "anthropic", models: ["claude-sonnet-4-5", "claude-opus-4-1"], plan: "team", authType: "oauth_subscription", weight: 5, app: "Claude" },
	{ client: "cursor", tool: "cursor", vendor: "cursor", models: ["claude-sonnet-4-5", "gpt-4.1"], plan: "business", authType: "subscription", weight: 4, app: "Cursor" },
	{ client: "codex", tool: "codex", vendor: "openai", models: ["gpt-4.1", "o4-mini"], plan: "", authType: "api_key", weight: 2, app: "ChatGPT" },
	{ client: "copilot", tool: "copilot", vendor: "github", models: ["gpt-4o"], plan: "business", authType: "subscription", weight: 2, app: "GitHub Copilot" },
];

/**
 * AI web services people visit, as the collector names them. A site with
 * `departments` is visited only by people in them: v0 was rejected, and only
 * the Product designers who trialled it still open it.
 */
const SITES = [
	{ service: "chatgpt", url: "https://chatgpt.com/", weight: 8 },
	{ service: "claude", url: "https://claude.ai/new", weight: 6 },
	{ service: "gemini", url: "https://gemini.google.com/app", weight: 3 },
	// SHIELD: Perplexity is a Marketing-only pilot (intake.js), and Le Chat a
	// habit of a few people in Product and Sales, not of the whole company.
	{ service: "perplexity", url: "https://www.perplexity.ai/", weight: 3, departments: ["Marketing"] },
	{ service: "notebooklm", url: "https://notebooklm.google.com/", weight: 1 },
	{ service: "lechat", url: "https://chat.mistral.ai/chat", weight: 1, departments: ["Product", "Sales"] },
	{ service: "v0", url: "https://v0.app/chat", weight: 1, departments: ["Product"] },
];

/** Desktop AI apps (names must match AI_APPS in lib/platform/collector/ai-catalog.ts). */
const DESKTOP_APPS = ["ChatGPT", "Claude", "Cursor", "GitHub Copilot", "Perplexity", "Grammarly Desktop", "Granola", "Ollama"];

/**
 * SHIELD: desktop apps only some people have: the Perplexity app with the
 * Marketing pilot, and Granola (meeting notes, waiting for review) on the
 * first two Sales laptops. Everyone else's pick never lands on them.
 */
const DESKTOP_APP_AUDIENCE = {
	Perplexity: { departments: ["Marketing"] },
	Granola: { departments: ["Sales"], first: 2 },
};

/** Paid AI subscriptions Northwind tracks. */
const SUBSCRIPTIONS = [
	{ name: "Claude Team", vendor: "anthropic", plan: "team", seatCost: 30, seats: 16, matchTools: "claude-code,claude,claude-desktop", matchPlans: "team" },
	{ name: "Cursor Business", vendor: "cursor", plan: "business", seatCost: 40, seats: 12, matchTools: "cursor", matchPlans: "business" },
	{ name: "ChatGPT Team", vendor: "openai", plan: "team", seatCost: 30, seats: 20, matchTools: "chatgpt,chatgpt-desktop", matchPlans: "team" },
	{ name: "GitHub Copilot Business", vendor: "github", plan: "business", seatCost: 19, seats: 14, matchTools: "copilot", matchPlans: "business" },
];

/**
 * SHIELD: how often each application ships, in days, and its major version.
 * A release is a pure function of the time, so the nightly seed and the
 * trickle agree without sharing state: each period is one minor version,
 * counted from the start of 2026.
 */
const RELEASE_CADENCE = {
	"support-assistant": { major: 3, days: 6 },
	"contract-reviewer": { major: 2, days: 11 },
	"sales-email-drafter": { major: 1, days: 9 },
	"analytics-copilot": { major: 2, days: 8 },
	"internal-search": { major: 4, days: 5 },
	"invoice-extractor": { major: 1, days: 13 },
};
const RELEASE_DAY = 24 * 60 * 60 * 1000;
const RELEASE_EPOCH = Date.UTC(2026, 0, 1);

const releaseIndex = (service, ts) => Math.floor((ts - RELEASE_EPOCH) / (RELEASE_CADENCE[service].days * RELEASE_DAY));

/** The version an application was running at `ts`. */
function releaseOf(service, ts) {
	return `${RELEASE_CADENCE[service].major}.${releaseIndex(service, ts)}.0`;
}

/** Every other release of an application is a rough one (more errors), so Releases has something to compare. */
function isRoughRelease(service, ts) {
	return releaseIndex(service, ts) % 2 === 1;
}

const pad = (n, width = 3) => String(n).padStart(width, "0");

/** Builds the people, deterministically from the seed. */
function buildPeople(seed) {
	const rng = createRng(`${seed}:people`);
	const people = [];
	const used = new Set();
	let index = 0;
	for (const department of DEPARTMENTS) {
		for (let i = 0; i < department.size; i++) {
			let first;
			let last;
			do {
				first = rng.pick(FIRST);
				last = rng.pick(LAST);
			} while (used.has(`${first} ${last}`));
			used.add(`${first} ${last}`);
			index += 1;
			const userName = `${first}.${last}`.toLowerCase();
			const mac = rng.chance(0.75);
			people.push({
				index,
				displayName: `${first} ${last}`,
				userName,
				email: `${userName}@${COMPANY.domain}`,
				department: department.name,
				jobTitle: rng.pick(department.titles),
				coder: Boolean(department.coder),
				hostName: `NWD-${mac ? "MBP" : "WIN"}-${pad(index)}`,
				osType: mac ? "darwin" : "windows",
				// The browser extension enrols as its own device (collector/browser-device.ts).
				browserHost: `browser:nwd-${pad(index, 4)}`,
				browser: mac ? "chrome" : "edge",
				// How heavily this person uses AI: 0.3 (light) to 1.6 (heavy).
				intensity: Number(rng.float(0.3, 1.6).toFixed(2)),
				// Each coder settles on a main coding agent.
				codingClient: department.coder ? rng.weighted(CODING_CLIENTS.map((c) => [c, c.weight])) : null,
			});
		}
	}
	// Managers: the first person in each department reports to nobody here.
	for (const department of DEPARTMENTS) {
		const members = people.filter((p) => p.department === department.name);
		for (const person of members.slice(1)) person.managerName = members[0].displayName;
	}
	return people;
}

function buildWorld(seed = "northwind") {
	return {
		seed,
		company: COMPANY,
		people: buildPeople(seed),
		departments: DEPARTMENTS,
		repositories: REPOSITORIES,
		models: MODELS,
		applications: APPLICATIONS,
		codingClients: CODING_CLIENTS,
		sites: SITES,
		desktopApps: DESKTOP_APPS,
		subscriptions: SUBSCRIPTIONS,
	};
}

/**
 * Who holds a seat on a subscription. The vendor's own seat list has every
 * seat; Shield360's record leaves three ChatGPT Team seats unassigned, which
 * Reconcile finds (postgres.js). Everyone else on a vendor's tool is on a
 * personal plan of their own.
 */
function seatHolders(world, sub, { recorded = true } = {}) {
	const unrecorded = recorded && sub.name === "ChatGPT Team" ? 3 : 0;
	return world.people.filter((p) => (sub.vendor === "openai" ? true : p.coder)).slice(0, sub.seats - unrecorded);
}

/** Personal plans, as a tool reports them, for people with no company seat from that vendor. */
const PERSONAL_PLANS = { anthropic: "pro", openai: "plus", cursor: "pro", github: "pro" };

/**
 * The plan a person's usage of a vendor's tool reports: the company plan when
 * they hold a seat on it (on the vendor's list, recorded or not), otherwise a
 * personal plan of their own — the shadow AI the Costs page finds.
 */
function planFor(world, person, vendor, companyPlan) {
	if (!companyPlan) return companyPlan;
	const sub = world.subscriptions.find((s) => s.vendor === vendor);
	if (!sub) return PERSONAL_PLANS[vendor] || companyPlan;
	return seatHolders(world, sub, { recorded: false }).includes(person) ? companyPlan : PERSONAL_PLANS[vendor] || companyPlan;
}


/** The sites one person visits (SITES' departments). */
function sitesFor(world, person) {
	return world.sites.filter((site) => !site.departments || site.departments.includes(person.department));
}


/** The desktop apps one person may have (DESKTOP_APP_AUDIENCE). */
function desktopAppsFor(world, person) {
	return world.desktopApps.filter((app) => {
		const audience = DESKTOP_APP_AUDIENCE[app];
		if (!audience) return true;
		if (!audience.departments.includes(person.department)) return false;
		if (!audience.first) return true;
		return world.people.filter((p) => p.department === person.department).indexOf(person) < audience.first;
	});
}

module.exports = { buildWorld, sitesFor, desktopAppsFor, COMPANY, seatHolders, planFor, releaseOf, isRoughRelease, RELEASE_CADENCE };
