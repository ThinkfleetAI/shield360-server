// SHIELD: the demo's application telemetry beside the cluster and its requests
// (infra.js): what users thought of the answers, the MCP servers found on
// laptops, what the browser extension recorded of AI interactions, and the
// prompts and contexts in the hub.
//
// Synthetic: messages and customers are invented, hosts are on the reserved
// .example domain, and no row holds a person's words. Pure functions of the
// world and time.

const { createHash } = require("node:crypto");
const { createRng } = require("./random");
const { collectorIdentity } = require("./telemetry");
const { isRoughRelease, releaseOf } = require("./world");
const { CUSTOMER_NAMES } = require("./infra");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

const FEEDBACK_COMMENTS = {
	good: ["Solved my problem on the first try.", "Clear and quick.", "Exactly the clause I needed.", ""],
	bad: ["The answer missed my order number.", "Too long, and it repeated itself.", "Quoted the wrong policy.", ""],
};

const hash = (value) => createHash("sha256").update(value).digest("hex").slice(0, 32);

/** Ratings on the customer-facing answers, a few a day. */
function feedbackRows(world, ctx, tenant) {
	const rng = createRng(`${world.seed}:feedback`);
	const rows = [];
	for (const service of ["support-assistant", "contract-reviewer", "sales-email-drafter"]) {
		const n = Math.round(ctx.days * (service === "support-assistant" ? 9 : 3));
		for (let i = 0; i < n; i++) {
			const ts = ctx.now - MINUTE - rng.int(0, ctx.days * DAY);
			const good = rng.chance(isRoughRelease(service, ts) ? 0.68 : 0.86);
			const stars = service === "contract-reviewer";
			const score = stars ? (good ? rng.int(4, 5) : rng.int(1, 3)) : good ? 1 : 0;
			rows.push({
				database_config_id: tenant,
				feedback_id: rng.hex(16),
				trace_id: rng.hex(32),
				span_id: rng.hex(16),
				created_at: iso(ts),
				score,
				scale: stars ? "stars" : "thumbs",
				normalised: stars ? (score - 1) / 4 : score,
				comment: rng.pick(FEEDBACK_COMMENTS[good ? "good" : "bad"]),
				comment_withheld: 0,
				user_hash: hash(`user:${rng.int(1, 60)}`),
				tenant_hash: hash(`tenant:${rng.pick(CUSTOMER_NAMES)}`),
				service_name: service,
				service_version: releaseOf(service, ts),
				metadata: {},
			});
		}
	}
	return rows;
}

/** MCP servers the collector found in AI clients' settings on engineers' laptops. */
const DISCOVERED_MCP = [
	{ identifier: "github", transport: "stdio", target: "github-mcp-server", clients: ["claude-code", "cursor"], reach: 6 },
	{ identifier: "postgres", transport: "stdio", target: "postgres-mcp", clients: ["claude-code"], reach: 3 },
	{ identifier: "filesystem", transport: "stdio", target: "mcp-server-filesystem", clients: ["claude-code", "cursor"], reach: 5 },
	{ identifier: "playwright", transport: "stdio", target: "playwright-mcp", clients: ["cursor"], reach: 2 },
	{ identifier: "notes", transport: "http", target: "mcp.notes.northwind-demo.example", clients: ["claude-code"], reach: 1 },
];

function discoveredMcpRows(world, ctx, tenant) {
	const rng = createRng(`${world.seed}:mcp-discovery`);
	const coders = world.people.filter((p) => p.coder);
	const rows = [];
	for (const server of DISCOVERED_MCP) {
		for (const person of coders.slice(0, server.reach)) {
			for (const client of server.clients) {
				rows.push({
					...collectorIdentity(tenant, person),
					detected_at: iso(ctx.now - rng.int(1, 40) * HOUR),
					kind: "mcp_server",
					identifier: server.identifier,
					catalog_id: "",
					name: server.identifier,
					vendor: "",
					version: "",
					path: "",
					os_user: person.userName,
					client,
					transport: server.transport,
					target: server.target,
					models: "",
					scan: "full",
					evidence: "",
				});
			}
		}
	}
	return rows;
}

const INTERACTIONS_PER_DAY = 40;
const INTERACTION_SITES = [["chatgpt.com", 6], ["claude.ai", 4], ["gemini.google.com", 2]];

/**
 * One AI interaction as the browser extension records it with content capture
 * off: where, how long, what kinds of data and the decision. Never the text.
 */
function interactionRow(rng, world, tenant, ts) {
	const person = rng.pick(world.people);
	const site = rng.weighted(INTERACTION_SITES);
	const kinds = rng.weighted([["", 8], ["email", 2], ["customer_name", 1]]);
	const decision = kinds ? rng.weighted([["redacted", 4], ["warned", 1]]) : "allowed";
	return {
		...collectorIdentity(tenant, person),
		host_name: person.browserHost,
		collector_id: `demo_browser_${person.index}`,
		event_id: rng.hex(24),
		occurred_at: iso(ts),
		source: "extension",
		client: site,
		site,
		account_type: rng.weighted([["company", 9], ["personal", 1]]),
		model: "",
		prompt_length: rng.int(40, 2400),
		attachment_count: 0,
		attachment_types: "",
		kinds,
		decision,
		sent: true,
		policy_version: "2026.10.1",
		prompt: "",
		response: "",
		response_length: rng.int(200, 3200),
		content_truncated: false,
	};
}

const stableUuid = (label) => {
	const h = createHash("sha256").update(label).digest("hex");
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** The prompts the apps use, and the shared contexts: invented text with no customer in it. */
const PROMPTS = [
	["support-reply", "You are Northwind's support assistant. Answer from the handbook, in two short paragraphs. Order: {{order_id}}. Question: {{question}}", ["1.2.0", "1.3.0"]],
	["clause-review", "Review this clause for {{contract_type}}. List anything unusual, and quote the words that concern you. Clause: {{clause}}", ["2.0.0"]],
	["sales-follow-up", "Draft a short follow-up to {{company}} after our call about {{topic}}. No more than five sentences.", ["1.0.0", "1.1.0"]],
];
const CONTEXTS = [
	["Refund policy", "Refunds are issued within 30 days of delivery, to the original payment method. Opened items may carry a restocking fee.", "What the support assistant may promise about refunds."],
	["Contract playbook", "Standard terms: 30-day payment, liability capped at twelve months of fees, Illinois governing law. Escalate anything else to Legal.", "Northwind's negotiating positions for the contract reviewer."],
];

function promptRows(world, ctx) {
	const prompts = [];
	const versions = [];
	const author = world.people[0].email;
	const at = (ago) => iso(ctx.now - ago).replace("T", " ").slice(0, 19);
	PROMPTS.forEach(([name, text, numbers], i) => {
		const id = stableUuid(`prompt:${name}`);
		prompts.push({ id, name, created_by: author, created_at: at((60 + i * 9) * DAY) });
		numbers.forEach((version, n) => {
			versions.push({ version_id: stableUuid(`prompt:${name}:${version}`), prompt_id: id, updated_by: author, updated_at: at((numbers.length - n) * 12 * DAY), version, status: "PUBLISHED", prompt: text, tags: '["production"]', meta_properties: "{}" });
		});
	});
	const contexts = CONTEXTS.map(([name, content, description], i) => ({ id: stableUuid(`context:${name}`), name, content, description, tags: "[]", meta_properties: "{}", status: "ACTIVE", created_by: author, created_at: at((40 + i * 6) * DAY), updated_at: at((6 + i) * DAY) }));
	return { prompts, versions, contexts };
}

/** Every row the seed writes for the above. */
function observabilityTelemetry(world, { now, days, tenant }) {
	const rng = createRng(`${world.seed}:observability`);
	const ctx = { now, days };
	const interactions = [];
	for (let i = Math.round(INTERACTIONS_PER_DAY * days); i > 0; i--) interactions.push(interactionRow(rng, world, tenant, now - MINUTE - rng.int(0, days * DAY)));
	return { feedback: feedbackRows(world, ctx, tenant), discovered: discoveredMcpRows(world, ctx, tenant), interactions, ...promptRows(world, ctx) };
}

/** The trickle's rows for a slice (from, to]. */
function liveInteractions(rng, world, { from, to, tenant, countIn, hours }) {
	const rows = [];
	for (let i = countIn(rng, INTERACTIONS_PER_DAY, hours, from, to); i > 0; i--) rows.push(interactionRow(rng, world, tenant, from + rng.int(1, Math.max(1, to - from))));
	return rows;
}

module.exports = { DISCOVERED_MCP, observabilityTelemetry, liveInteractions };
