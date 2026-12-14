// Postgres side of the demo seeder: the demo organisation, its project and
// data source, the shared demo user, and the governance records the screens
// show (inventory decisions, risks, alerts, budgets, findings, subscriptions,
// devices, agent identities, audit history).
//
// Re-running resets: every demo-scoped record below is deleted and created
// again. The organisation, user, project and database config keep fixed ids,
// so the deployment's SHIELD360_DEMO_* settings stay valid across resets.
// Nothing outside those ids is ever touched; the seeder refuses to run if an
// id is already in use by something that is not the demo.

const { demoColleagues } = require("./colleagues");
const { createHash, randomBytes } = require("node:crypto");
const { createRng } = require("./random");
const { buildCompliance } = require("./compliance");
const { buildIntake } = require("./intake");
// SHIELD: transports between the demo's environments.
const { buildTransports, environmentIds } = require("./transports");
// SHIELD: AI system impact assessments.
const { buildImpactAssessments } = require("./impact");
// SHIELD: AI account identity — personal versus company AI accounts.
const { buildAiAccounts } = require("./ai-accounts");
const { m365CopilotRecords } = require("./m365-copilot");
// SHIELD: agent data gateway.
const { buildDataGatewayRecords } = require("./data-gateway");
// SHIELD: agent authorization.
const { buildAgentAuthorization } = require("./agent-authorization");
// SHIELD: the command center's named apps, and the oversight pages (cases, vendors, model testing, inbound agents).
const { raspAlerts, raspSettings, raspVulnerabilityStatuses } = require("./app-protection");
const { buildCodeScans } = require("./code-scans");
const { buildCases, buildVendors, buildModelTesting, buildInbound } = require("./oversight");
const { DAY, HOUR, agentKey, isSilent } = require("./telemetry");
// SHIELD: Edge, on-call and incidents, code security, uptime, issues, behavior, flags, the NAIC registers.
const { buildPlatformRecords, createPlatformRecords, PLATFORM_TABLES } = require("./platform-records");
// SHIELD: rules, Bot Check, playbooks, threat intel, risk, problems, funnels, usage, cloud metrics.
const { buildSecurityOps, createSecurityOpsRecords, SECURITY_OPS_TABLES, CLOUD_CONNECTION_TABLE } = require("./security-ops");
const { DISCOVERED_MCP } = require("./observability");
const { seatHolders } = require("./world");
// SHIELD: the data source password is stored encrypted, as the app stores it.
const { sealSecret } = require("../../../prisma/encrypted-value");

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
/** A hash of random bytes: a credential column that no token will ever match. */
const unusableTokenHash = () => sha256(randomBytes(32));

/** The approved-model list as first set up; models approved through AI requests follow (intake.js). */
const APPROVED_MODEL_PATTERNS = ["gpt-4o*", "gpt-4.1*", "claude-*-4-*", "gemini-2.5-*", "text-embedding-3-*"];

/** The records to create, built without a database so they can be tested. */
function buildRecords(world, ids, now, options = {}) {
	const rng = createRng(`${world.seed}:postgres`);
	const at = (msAgo) => new Date(now - msAgo);
	const coders = world.people.filter((p) => p.coder);
	const lead = (dept) => world.people.find((p) => p.department === dept);
	const cfg = ids.databaseConfigId;
	const org = ids.organisationId;

	const subscriptions = world.subscriptions.map((sub, i) => ({
		id: `demo_sub_${i + 1}`,
		databaseConfigId: cfg,
		name: sub.name,
		vendor: sub.vendor,
		plan: sub.plan,
		seatCostMonthly: sub.seatCost,
		currency: "USD",
		seatsPurchased: sub.seats,
		matchTools: sub.matchTools,
		matchPlans: sub.matchPlans,
		notes: "",
	}));
	const seats = [];
	world.subscriptions.forEach((sub, i) => {
		const holders = seatHolders(world, sub);
		for (const person of holders) {
			seats.push({ id: `demo_seat_${i + 1}_${person.index}`, subscriptionId: `demo_sub_${i + 1}`, userName: person.userName, displayName: person.displayName, assignedAt: at(rng.int(30, 300) * DAY) });
		}
	});

	const devices = world.people.map((p) => ({
		id: `demo_device_${p.index}`,
		databaseConfigId: cfg,
		tokenHash: unusableTokenHash(),
		hostname: p.hostName,
		username: p.userName,
		osType: p.osType,
		arch: p.osType === "darwin" ? "arm64" : "amd64",
		collectorVersion: "1.14.2",
		// SHIELD: machine (the collector), as enrolment records it.
		kind: "machine",
		enrolledAt: at(rng.int(40, 200) * DAY),
		// The one quiet laptop (telemetry.js isSilent) last checked in two days ago.
		lastSeenAt: isSilent(p) ? at(50 * HOUR) : at(rng.int(1, 55) * 60 * 1000),
	}));
	// The browser extension on each person's browser, enrolled as its own
	// device (collector/browser-device.ts); it checks in while the browser is open.
	for (const p of world.people) {
		devices.push({
			id: `demo_browser_${p.index}`,
			databaseConfigId: cfg,
			tokenHash: unusableTokenHash(),
			hostname: p.browserHost,
			username: p.userName,
			osType: p.browser,
			arch: "",
			collectorVersion: "extension/1.4.0",
			kind: "browser",
			enrolledAt: at((30 + (p.index % 40)) * DAY),
			// The quiet laptop's browser extension still checks in: its collector
			// stopped, not the person — the fleet shows a computer worth a look.
			lastSeenAt: at((2 + (p.index % 9)) * 60 * 1000),
		});
	}

	const budgets = [
		{ name: "Company AI spend", scopeType: "project", scopeValue: null, scopeLabel: world.company.projectName, period: "monthly", amountUsd: 12000 },
		{ name: "Engineering coding agents", scopeType: "team", scopeValue: "Engineering", scopeLabel: "Engineering", period: "monthly", amountUsd: 4500 },
		{ name: "Claude Code", scopeType: "tool", scopeValue: "claude-code", scopeLabel: "Claude Code", period: "monthly", amountUsd: 2500 },
		{ name: "Opus usage", scopeType: "model", scopeValue: "claude-opus-4-1", scopeLabel: "claude-opus-4-1", period: "monthly", amountUsd: 600 },
		{ name: "Data Science quarter", scopeType: "team", scopeValue: "Data Science", scopeLabel: "Data Science", period: "quarterly", amountUsd: 9000 },
	].map((b, i) => ({ id: `demo_budget_${i + 1}`, organisationId: org, projectId: ids.projectId, databaseConfigId: cfg, basis: "total", thresholds: [50, 80, 100], enabled: true, status: "no_data", ...b }));

	const alertSpecs = [
		["budget.threshold", "warning", "Engineering coding agents passed 80% of its monthly budget", "firing", 6 * HOUR],
		["prompt_injection.detected", "critical", "Prompt injection blocked in a Claude Code session", "firing", 3 * HOUR],
		["guard.sensitive_data", "warning", "Customer email addresses redacted before reaching ChatGPT", "acknowledged", 20 * HOUR],
		["models.unapproved_use", "warning", "An unapproved model (deepseek-chat) was used through OpenRouter", "firing", 30 * HOUR],
		["collector.silent", "warning", `${world.people.find(isSilent).hostName} has not reported for two days`, "firing", 26 * HOUR],
		["spend.spike", "info", "contract-reviewer spend doubled week on week", "resolved", 4 * DAY],
		["policy.violation", "critical", "Agent tried to write to the production orders database", "acknowledged", 2 * DAY],
		["inventory.new_asset", "info", "New AI tool seen: v0", "resolved", 6 * DAY],
		["guard.blocked", "warning", "AWS access key blocked in a prompt", "resolved", 9 * DAY],
		["risk.threshold", "warning", "Risk score for Shadow AI rose above the register's threshold", "firing", 12 * HOUR],
	];
	const alerts = alertSpecs.map(([kind, severity, title, status, ago], i) => ({
		id: `demo_alert_${i + 1}`,
		organisationId: org,
		projectId: ids.projectId,
		databaseConfigId: cfg,
		kind,
		severity,
		title,
		body: "",
		dedupeKey: `demo:${kind}:${i}`,
		openKey: status === "resolved" ? null : `demo:${kind}:${i}`,
		attributes: {},
		status,
		occurrences: rng.int(1, 9),
		firedAt: at(ago),
		lastSeenAt: at(Math.max(ago - rng.int(0, 5) * HOUR, 10 * 60 * 1000)),
		resolvedAt: status === "resolved" ? at(ago - HOUR) : null,
		acknowledgedAt: status === "acknowledged" ? at(ago - 30 * 60 * 1000) : null,
		acknowledgedByEmail: status === "acknowledged" ? lead("Engineering").email : null,
	}));

	// What people decided about every asset the inventory finds in the demo's
	// telemetry (keys as inventory/keys.ts makes them): an owner and a risk
	// rating for each, reviewed in the last few months, so the inventory
	// controls are met. Three assets seen in the last fortnight are owned and
	// rated but not reviewed yet. Keys no telemetry produces would show as
	// assets no longer seen, so a test checks this list against the world.
	const invRng = createRng(`${world.seed}:inventory`);
	const app = (service) => `otel:${agentKey("northwind-prod", "production", service)}`;
	const inventoryDecisions = [
		// Coding agents and their vendors
		["tool:claudecode", "low", "Approved for all engineers under the Claude Team plan.", "Engineering", null, "Coding assistant", "Writing and reviewing code"],
		["tool:cursor", "low", "Approved; privacy mode enforced in the business plan.", "Engineering", null, "Coding assistant", "Writing and reviewing code"],
		["tool:copilot", "low", "Approved for engineers on the business plan.", "Engineering", null, "Code completion", "Inline completion in the IDE"],
		["tool:githubcopilot", "low", "Desktop app of the approved Copilot plan.", "Engineering", null, "Code completion", "Inline completion in the IDE"],
		["tool:codex", "medium", "Under review: API-key billing bypasses the seat plan.", "Engineering", "under_review", "Coding assistant", "Writing code from the terminal"],
		// Chat assistants on the web and desktop
		["tool:chatgpt", "medium", "ChatGPT Team is approved. Personal ChatGPT plans are still seen on machines without a Team seat: not approved, and those people are being moved onto the Team plan.", "Finance", null, "General assistant", "Drafting, summarizing and research"],
		["tool:claude", "medium", "Claude Team only; projects shared per department.", "Legal", null, "General assistant", "Drafting, summarizing and research"],
		["tool:chatgptdesktop", "medium", "ChatGPT Team desktop app; same workspace as the web. Signed in with a personal plan on some machines, which is not approved.", "Finance", null, "General assistant", "Drafting and summarizing"],
		["tool:claudedesktop", "medium", "Claude Team desktop app for Legal.", "Legal", null, "General assistant", "Contract summaries"],
		["tool:gemini", "medium", "Allowed through the Workspace license; no customer data.", "Marketing", null, "General assistant", "Marketing copy and research"],
		["tool:notebooklm", "medium", "Workspace license; internal documents only.", "Product", null, "Research notebook", "Summarizing product research"],
		["tool:perplexity", "medium", "Seen in the browser; no contract yet.", "Marketing", "under_review", "Search assistant", "Market research"],
		["tool:lechat", "medium", "Consumer chat from an unapproved vendor; users told to move to Claude.", "Product", null, "General assistant", "Ad hoc questions"],
		["tool:v0", "high", "Not approved: code uploaded to an unvetted vendor.", "Product", "rejected", "UI prototyping", "Generating front-end mock-ups"],
		["tool:grammarlydesktop", "low", "Writing assistant; enterprise plan being evaluated.", "Marketing", null, "Writing assistant", "Proofreading", true],
		["tool:granola", "medium", "Meeting notes app seen on two laptops; review pending.", "Sales", null, "Meeting notes", "Call notes", true],
		["tool:ollama", "medium", "Local models on a data scientist's laptop; no data leaves the machine.", "Data Science", null, "Local models", "Offline experiments", true],
		// Scripts calling AI APIs, seen on the network
		["tool:python3", "low", "Notebooks and ETL jobs calling the approved APIs with team keys.", "Data Science", null, "Scripts", "Data science notebooks"],
		["tool:node", "low", "Build scripts calling the approved APIs.", "Engineering", null, "Scripts", "Internal tooling"],
		["tool:curl", "low", "Ad hoc API calls from engineers' shells.", "Engineering", null, "Scripts", "Testing API calls"],
		// Vendors
		["vendor:openai", "low", "DPA signed; zero data retention on the API.", "Finance", null, "Model provider", "API and ChatGPT Team"],
		["vendor:anthropic", "low", "DPA signed.", "Finance", null, "Model provider", "API and Claude Team"],
		["vendor:google", "low", "Covered by the Workspace agreement.", "Finance", null, "Model provider", "Gemini API and Workspace"],
		["vendor:github", "low", "Enterprise agreement in place.", "Finance", null, "Tool vendor", "Copilot Business"],
		["vendor:cursor", "low", "Business plan with privacy mode; DPA signed.", "Finance", null, "Tool vendor", "Cursor Business"],
		["vendor:perplexity", "medium", "No agreement yet; approved for the Marketing pilot with the tool.", "Finance", null, "Tool vendor", "Search assistant"],
		["vendor:mistral", "medium", "No agreement; consumer use only.", "Finance", null, "Model provider", "Le Chat"],
		["vendor:vercel", "high", "No agreement for v0; rejected with the tool.", "Finance", null, "Tool vendor", "v0"],
		["vendor:grammarly", "low", "Enterprise agreement under negotiation.", "Finance", null, "Tool vendor", "Grammarly"],
		["vendor:granola", "medium", "No agreement yet.", "Finance", null, "Tool vendor", "Granola", true],
		["vendor:local", "low", "Models run on the device; nothing is sent to a vendor.", "Data Science", null, "Local models", "Ollama"],
		["vendor:aws", "low", "Bedrock covered by the AWS enterprise agreement.", "Finance", null, "Cloud provider", "Bedrock and SageMaker"],
		// Models
		...Object.keys(world.models).map((model) => [`model:${model}`, model === "claude-opus-4-1" ? "medium" : "low", model === "claude-opus-4-1" ? "Allowed for legal review only; costly." : "On the approved list.", model.startsWith("claude") ? "Legal" : model.startsWith("gemini") ? "Finance" : "Engineering", null, "Model", "Used by the LLM applications and coding agents"]),
		["model:deepseek-chat", "high", "Rejected: data residency.", "Engineering", "rejected", "Model", "Not allowed"],
		// LLM applications Northwind built
		...world.applications.map((a) => [app(a.service), a.service === "support-assistant" || a.service === "contract-reviewer" ? "medium" : "low", a.service === "support-assistant" ? "Customer-facing; PII masked at the gateway." : a.service === "contract-reviewer" ? "Handles contracts; human review of every output." : "Internal use; no customer data.", a.department, null, "LLM application", a.service.replace(/-/g, " ")]),
		// Coding agents are the tool: records above. The inventory keys a coding
		// client by its tool, not by the agents materializer's key, so records
		// under that key matched nothing and listed as "AI application" rows
		// named by a hex id.
		// API keys
		...[1, 2, 3, 4, 6].map((k) => [`api_key:${k <= 4 ? "openai_costs" : "anthropic_costs"}:key_demo_${k}`, "low", "Owned and rotated every 90 days.", "Engineering", null, "API key", "Application key"]),
		// Agents and MCP servers behind the gateway
		["gateway:demo_agent_triage", "low", "Labels tickets; read-only access to docs.", "Customer Support", null, "Agent", "Ticket triage"],
		["gateway:demo_agent_release", "low", "Reads merged pull requests only.", "Engineering", null, "Agent", "Release notes"],
		["gateway:demo_agent_analyst", "medium", "Read replica only; production writes blocked by policy.", "Data Science", null, "Agent", "Order trend questions"],
		["mcp:demo_tool_github", "low", "Scoped to read pull requests.", "Engineering", null, "MCP server", "Repositories"],
		["mcp:demo_tool_docs", "low", "Engineering handbook search.", "Engineering", null, "MCP server", "Docs search"],
		["mcp:demo_tool_postgres", "medium", "Read replica; no write grants.", "Data Science", null, "MCP server", "Orders data"],
		// The MCP servers the collector found on laptops (observability.js DISCOVERED_MCP).
		...DISCOVERED_MCP.map((server) => [`mcpcfg:${server.identifier}`, server.identifier === "notes" ? "medium" : "low", server.identifier === "notes" ? "Personal notes server on one laptop; asked to remove it." : "Found in AI clients' settings; reviewed.", "Engineering", null, "MCP server", "Local developer tooling", true]),
		// The data gateway's identities for two LLM applications (data-gateway.js
		// links each to its traces): rated as the application, assessed with it.
		// Last, so the rows above keep their seeded dates.
		["gateway:demo_agent_support", "medium", "Identity of the support-assistant application; customer PII masked by its data authorization.", "Customer Support", null, "Agent", "Customer data for support answers"],
		["gateway:demo_agent_copilot", "low", "Identity of the analytics-copilot application; aggregates only, no personal data.", "Data Science", null, "Agent", "Aggregate sales and workforce data"],
	];
	const inventory = inventoryDecisions.map(([assetKey, riskRating, notes, dept, statusOverride, purpose, useCase, recent], i) => {
		const detected = recent ? invRng.int(9, 13) : invRng.int(40, 120);
		const reviewed = invRng.int(3, Math.min(detected - 1, 60));
		return {
			id: `demo_inv_${i + 1}`,
			databaseConfigId: cfg,
			assetKey,
			owner: lead(dept).displayName,
			businessOwner: lead(dept).displayName,
			riskRating,
			riskRationale: notes,
			notes,
			purpose,
			useCase,
			statusOverride: statusOverride || null,
			conditions: "",
			reviewedAt: recent ? null : at(reviewed * DAY),
			decidedAt: statusOverride ? at(reviewed * DAY) : null,
			detectedAt: at(detected * DAY),
		};
	});

	// SHIELD: AI intake — the AI requests (intake.js). A decided request's
	// decision is on its inventory asset, as the app records it (intake/effects.ts).
	const intake = buildIntake(world, ids, now);
	for (const record of inventory) {
		const decision = intake.inventory[record.assetKey];
		if (decision) Object.assign(record, decision);
	}

	const risks = [
		["Customer data pasted into consumer chatbots", "data_leakage", 4, 4, "treating", "mitigate", "Browser extension redacts PII; training for Support in November."],
		["Shadow AI: unapproved web tools", "shadow_ai", 3, 3, "open", null, ""],
		["Prompt injection through fetched web pages", "prompt_injection", 3, 4, "treating", "mitigate", "Injection guard in enforce mode for coding agents."],
		["Agents with write access to production databases", "excessive_agency", 2, 5, "treating", "mitigate", "Sequence policy blocks production writes; read-only grants for agents."],
		["Coding-agent spend outpacing budget", "cost", 4, 2, "accepted", "accept", "Accepted until Q1 planning; budget alerts at 80%."],
		["Single-vendor dependence for contract review", "vendor", 2, 3, "open", null, ""],
		["EU AI Act transparency obligations for the support assistant", "compliance", 2, 4, "closed", "mitigate", "Disclosure added to the chat widget."],
	].map(([title, category, likelihood, impact, status, treatment, plan], i) => ({
		id: `demo_risk_${i + 1}`,
		// When each risk was entered, so a review period counts the ones added in it.
		createdAt: at([130, 125, 98, 118, 60, 45, 150][i] * DAY),
		databaseConfigId: cfg,
		title,
		description: title,
		category,
		likelihood,
		impact,
		status,
		treatment,
		treatmentPlan: plan,
		owner: rng.pick([lead("Legal"), lead("Engineering"), lead("Finance")]).displayName,
		reviewDate: new Date(now + rng.int(10, 80) * DAY),
		assetKeys: [],
		source: "manual",
		closedAt: status === "closed" ? at(5 * DAY) : null,
		// SHIELD: an acceptance, as the app records one (risk/records.ts): a
		// rationale and an expiry. Without the expiry the hourly risk scan took
		// it as run out and reopened it, with an alert, after every reset.
		...(status === "accepted"
			? { acceptedAt: at(30 * DAY), acceptanceExpiresAt: new Date(now + 90 * DAY), acceptanceRationale: plan }
			: {}),
	}));

	// Risks the hourly risk scan raises from what was observed
	// (governance/risk/rules.ts), entered ahead of it under the keys it uses, so
	// each has the owner a real register would have given it: the scan refreshes
	// a risk's evidence and likelihood by key and keeps its owner, impact and
	// status. A key the scan does not raise is created by it, without an owner.
	const OBSERVED_TREATMENT = {
		data_leakage: "Mask sensitive data in every channel and coach the people who sent it.",
		prompt_injection: "Block detected injections at the agent guard and review the tool output that carried them.",
		excessive_agency: "Narrow the agent's permissions and enforce the sequence policy in block mode.",
		shadow_ai: "Offer the approved alternative and block the tool once its users have moved.",
		unapproved_ai: "Route requests to approved models and block the rest at the gateway.",
	};
	const observedOwner = { data_leakage: lead("Legal"), prompt_injection: lead("Engineering"), excessive_agency: lead("Engineering"), shadow_ai: lead("Product"), unapproved_ai: lead("Product") };
	const observed = [
		...["gemini.google.com", "chatgpt.com", "claude.ai", "proxy", "cursor", "claude-code", "copilot", "codex"].map((tool) => ["sensitive_data", tool, `Sensitive data sent to AI through ${tool}`, "data_leakage", 5]),
		...["codex", "cursor", "copilot", "claude-code"].map((tool) => ["prompt_injection", tool, `Prompt injection reaching ${tool}`, "prompt_injection", 5]),
		...["codex", "cursor", "copilot", "claude-code"].map((tool) => ["agent_sequence", tool, `${tool} broke an agent sequence policy`, "excessive_agency", 5]),
		...[["tool:ollama", "Ollama"], ["tool:lechat", "Le Chat"], ["tool:granola", "Granola"], ["tool:grammarlydesktop", "Grammarly Desktop"]].map(([key, name]) => ["shadow_ai", key, `Shadow AI: AI tool ${name} is used outside the approved list`, "shadow_ai", 3]),
		["rejected_in_use", "tool:v0", "Rejected AI tool v0 is still in use", "unapproved_ai", 4],
		...["deepseek-chat", "llama-3.3-70b", "grok-4"].map((model) => ["unapproved_model", model, `Requests to unapproved model ${model}`, "unapproved_ai", 4]),
		// The access review finds each gateway agent holding a tool it never calls (grants below), so the scan raises these too.
		...[["demo_agent_triage", "support-triage-bot"], ["demo_agent_release", "release-notes-writer"], ["demo_agent_analyst", "orders-analyst"]].map(([id, name]) => ["unused_access", `gateway:${id}`, `Agent ${name} holds access it does not use`, "excessive_agency", 4]),
	].map(([rule, subject, title, category, impact], i) => ({
		id: `demo_observed_risk_${i + 1}`,
		createdAt: at((20 + (i % 9) * 3) * DAY),
		databaseConfigId: cfg,
		title,
		description: "",
		category,
		likelihood: 3,
		impact,
		status: "open",
		// SHIELD: triaged by their owner, as the NIST AI RMF risks.managed check expects of a high risk.
		treatment: "mitigate",
		treatmentPlan: OBSERVED_TREATMENT[category],
		owner: observedOwner[category].displayName,
		reviewDate: new Date(now + (14 + (i % 5) * 7) * DAY),
		assetKeys: subject.includes(":") ? [subject] : [],
		source: rule,
		autoKey: `${rule}:${subject}`,
		closedAt: null,
	}));
	risks.push(...observed);

	// The AI analyst's findings, shaped as its checks and weekly briefing store
	// them (analyst/checks, analyst/narrative/write.ts), so the savings total,
	// the briefing card and each finding's evidence show. The analyst itself is
	// off in the demo: these are what it found before.
	const day0 = new Date(now - ((new Date(now).getUTCDay() + 6) % 7) * DAY);
	const weekStart = new Date(Date.UTC(day0.getUTCFullYear(), day0.getUTCMonth(), day0.getUTCDate()) - 7 * DAY);
	const weekEnd = new Date(weekStart.getTime() + 7 * DAY);
	const fmt = (d, year) => d.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}) });
	const weekLabel = `${fmt(weekStart)} to ${fmt(new Date(weekEnd.getTime() - 1), true)}`;
	const check = (id, remediation, assumptions) => ({ id, remediation, docs: null, assumptions, autoResolved: false });
	const evidence = (extra, counts = [], links = []) => ({ links, counts, timeRange: { start: at(7 * DAY).toISOString(), end: at(0).toISOString() }, subjects: [], ...extra });
	const findingSpecs = [
		["cost", "warning", "check", "Three Claude Team seats unused for 30+ days", "Three seats on Claude Team have had no activity for over 30 days. Reassign or release them.", evidence({ check: check("idle_seats", "Release or reassign seats nobody has used in 30 days.", ["Seats priced at the plan's list price", "Activity read from the vendor's seat report"]), estimate: { monthlyLow: 90, monthlyHigh: 90, currency: "USD" } }, [{ label: "Idle seats", value: 3 }], [{ label: "Subscriptions", href: "/costs?tab=subscriptions" }])],
		["cost", "warning", "check", "contract-reviewer uses Opus for routine clauses", "Most of contract-reviewer's Opus calls are short clause extractions. Routing them to Sonnet would cut their cost by about 70%.", evidence({ check: check("premium_model_light_work", "Route short, routine requests to a cheaper model.", ["Calls under 2,000 output tokens counted as routine", "List prices"]), estimate: { monthlyLow: 140, monthlyHigh: 260, currency: "USD" } }, [{ label: "Routine Opus calls", value: 212 }], [{ label: "Costs", href: "/costs" }])],
		["cost", "info", "check", "Prompt caching is off for the support assistant", "The support assistant resends the same 2,000-token system prompt on every call. Turning on prompt caching would cut its input cost.", evidence({ check: check("missed_prompt_caching", "Turn on prompt caching for repeated system prompts.", ["Repeated prefix over 1,024 tokens", "Provider's cache discount"]), estimate: { monthlyLow: 35, monthlyHigh: 70, currency: "USD" } })],
		["auditor", "info", "check", "Two models had no price until this week", "gpt-4.1 and text-embedding-3-small had no price in Manage Models, so their cost read as zero. Prices were added.", evidence({ check: check("missing_prices", "Add a price for every model in use.", ["Models seen in the last 30 days"]) })],
		["investigation", "critical", "alert", "Repeated attempts to send AWS keys to ChatGPT from one laptop", "Five blocked attempts in two days from the same machine; the key has been rotated.", evidence({}, [{ label: "Blocked attempts", value: 5 }], [{ label: "Data protection", href: "/compliance/data-protection" }])],
		["drift", "info", "check", "Cursor usage up 40% after the new hire cohort", "Expected: seats were added last week for the new engineers.", evidence({})],
		["policy", "warning", "check", "Codex is billed by API key outside the seat plan", "Two engineers use Codex with personal API keys; consider moving them to the team plan.", evidence({})],
		[
			"narrative",
			"info",
			"narrative",
			`Weekly briefing: ${weekLabel}`,
			"AI spend rose 8% on the week before, driven by coding agents. No critical incidents: prompt-injection attempts were blocked and personal data was masked in every case. One open gap: v0, a rejected tool, is still used from the browser; a finding is open. The open cost findings could save $265 to $420 a month.",
			evidence({ narrative: { week: weekStart.toISOString().slice(0, 10), source: "template", unavailable: [], facts: { week: { start: weekStart.toISOString(), end: weekEnd.toISOString(), label: weekLabel }, currency: "USD", spend: { thisWeek: 3480, lastWeek: 3220, changePct: 8 }, risks: { live: 5, highOrCritical: 1, top: [{ title: "Customer data pasted into consumer chatbots", score: 16, level: "high" }] }, controls: null, findings: { newThisWeek: 3, byKind: { cost: 2, auditor: 1 }, notable: [{ title: "contract-reviewer uses Opus for routine clauses", kind: "cost", severity: "warning" }], savings: { monthlyLow: 265, monthlyHigh: 420, findings: 3 } }, violations: { thisWeek: 96, lastWeek: 104, blocked: 31, sentAnyway: 0 }, inventory: { newAssets: 3, total: 66 }, decisions: { withinDays: 30, inventory: 2, risks: 1 } } } }, [{ label: "Spend this week", value: 3480 }, { label: "New findings", value: 3 }, { label: "Violations", value: 96 }, { label: "High or critical risks", value: 1 }], [{ label: "Executive", href: "/executive" }, { label: "Risk register", href: "/compliance/risk-register" }, { label: "Controls", href: "/compliance/controls" }]),
		],
	];
	const findings = findingSpecs.map(([kind, severity, sourceType, title, summary, ev], i) => ({
		id: `demo_finding_${i + 1}`,
		organisationId: org,
		databaseConfigId: cfg,
		kind,
		severity,
		title,
		summary,
		confidence: kind === "narrative" ? "high" : rng.pick(["high", "medium"]),
		evidence: ev,
		subjects: [],
		sourceType,
		sourceId: kind === "narrative" ? "weekly-briefing" : `demo-${i + 1}`,
		dedupeKey: `demo:finding:${i + 1}`,
		status: kind === "investigation" ? "acknowledged" : "new",
		createdAt: kind === "narrative" ? new Date(Math.min(weekEnd.getTime() + 7 * HOUR, now - HOUR)) : at(rng.int(2, 120) * HOUR),
	}));

	// SHIELD: the analyst checks' last run, counting the check findings it raised
	// (not the briefing or the alert investigations), so "N raised, 0 resolved"
	// agrees with the inbox after every reset.
	const checkFindings = findings.filter((f) => f.kind !== "narrative" && f.kind !== "investigation");
	const lastCheckRun = new Date(Math.max(...checkFindings.map((f) => f.createdAt.getTime()), now - 20 * HOUR));
	const analystCheckScan = {
		databaseConfigId: cfg,
		organisationId: org,
		lastTrigger: "schedule",
		lastStartedAt: lastCheckRun,
		lastFinishedAt: new Date(Math.min(lastCheckRun.getTime() + 90 * 1000, now)),
		lastOutcome: "ok",
		summary: { raised: checkFindings.length, reopened: 0, resolved: 0, failedChecks: [] },
	};

	// The MCP servers behind the gateway, each with the tools it offers (as the
	// gateway's catalog refresh records them), and the agents' grants. The
	// agents' calls are in ClickHouse (telemetry.js GATEWAY_AGENTS).
	const tool = (name, description) => ({ name, description, inputSchema: { type: "object", properties: {} } });
	const toolResources = [
		{ id: "demo_tool_github", kind: "mcp_server", name: "GitHub", slug: "github", description: "Repositories and pull requests", toolCatalog: [tool("list_pull_requests", "List pull requests in a repository"), tool("get_pull_request", "Read one pull request"), tool("create_issue", "Open an issue"), tool("merge_pull_request", "Merge a pull request")] },
		{ id: "demo_tool_postgres", kind: "mcp_server", name: "Orders database (read replica)", slug: "orders-db", description: "Read-only access to the orders replica", toolCatalog: [tool("query", "Run a read-only SQL query"), tool("list_tables", "List tables"), tool("describe_table", "Describe a table's columns"), tool("execute", "Run a statement that changes data")] },
		{ id: "demo_tool_docs", kind: "mcp_server", name: "Internal docs", slug: "internal-docs", description: "Engineering handbook search", toolCatalog: [tool("search", "Search the handbook"), tool("get_page", "Read one page"), tool("create_page", "Create a page")] },
	].map((t) => ({ ...t, databaseConfigId: cfg, settings: {}, enabled: true, createdByUserId: ids.userId, catalogRefreshedAt: at(2 * DAY) }));
	const agents = [
		{ id: "demo_agent_triage", name: "support-triage-bot", description: "Labels and routes support tickets" },
		{ id: "demo_agent_release", name: "release-notes-writer", description: "Drafts release notes from merged PRs" },
		{ id: "demo_agent_analyst", name: "orders-analyst", description: "Answers questions about order trends" },
	].map((a, i) => ({ ...a, databaseConfigId: cfg, tokenHash: unusableTokenHash(), tokenPrefix: `s360ag_demo${a.id.slice(-4)}`, createdByUserId: ids.userId, createdAt: at((120 - i * 10) * DAY), lastUsedAt: at(rng.int(1, 30) * 60 * 1000) }));
	// The triage bot's grant includes get_page, which it never calls: least privilege suggests narrowing it.
	const grants = [
		["demo_agent_triage", "demo_tool_docs", ["search", "get_page"]],
		["demo_agent_release", "demo_tool_github", ["list_pull_requests", "get_pull_request"]],
		["demo_agent_analyst", "demo_tool_postgres", ["query", "list_tables"]],
	].map(([agentId, resourceId, tools], i) => ({ id: `demo_grant_${i + 1}`, databaseConfigId: cfg, agentId, resourceKind: "tool_resource", resourceId, tools, scopes: [], scopeLabels: {}, createdByUserId: ids.userId, createdAt: at((110 - i * 10) * DAY) }));

	const auditSpecs = [
		["change", "collector.policy.update", 2 * DAY, lead("Engineering")],
		["change", "governance.inventory.asset.update", 3 * DAY, lead("Legal")],
		["change", "budgets.create", 6 * DAY, lead("Finance")],
		["auth", "auth.sign-in", 5 * HOUR, lead("Engineering")],
		["auth", "auth.sign-in", 26 * HOUR, lead("Legal")],
		["access", "visibility.person.read", 30 * HOUR, lead("Engineering")],
		["change", "governance.risks.update", 4 * DAY, lead("Legal")],
		["change", "alerting.rules.create", 8 * DAY, lead("Engineering")],
		// The last day: people signing in and looking things up.
		["auth", "auth.sign-in", 2 * HOUR, lead("Legal")],
		["auth", "auth.sign-in", 3 * HOUR, lead("Finance")],
		["access", "compliance.data-protection.export", 4 * HOUR, lead("Legal")],
		["access", "visibility.computer.read", 7 * HOUR, lead("Engineering")],
		["change", "governance.inventory.asset.update", 9 * HOUR, lead("Product")],
		["auth", "auth.sign-in", 20 * HOUR, lead("Customer Support")],
	];
	const audit = auditSpecs.map(([category, action, ago, person], i) => ({
		id: `demo_audit_${i + 1}`,
		organisationId: org,
		databaseConfigId: cfg,
		category,
		action,
		outcome: "success",
		actorType: "user",
		actorEmail: person.email,
		metadata: {},
		createdAt: at(ago),
	}));

	// Where alerts go, and the rules that raise them. The channel's address is
	// on the reserved .example domain, and the delivery job never sends
	// anything for the demo organisation (lib/alerts/delivery.ts).
	const alertChannels = [
		{ id: "demo_channel_governance", organisationId: org, name: "AI governance team", type: "email", enabled: true, config: { recipients: [`ai-governance@${world.company.domain}`] }, createdAt: at(118 * DAY), lastTestedAt: at(111 * DAY), lastTestOk: true },
		{ id: "demo_channel_security", organisationId: org, name: "Security on-call", type: "email", enabled: true, config: { recipients: [`security-oncall@${world.company.domain}`] }, createdAt: at(118 * DAY), lastTestedAt: at(111 * DAY), lastTestOk: true },
	];
	const ruleSpecs = [
		["Governance events", "event", { kinds: ["*"], minSeverity: "warning" }, "warning", ["demo_channel_governance"]],
		["Daily AI spend over $1,500", "spend_over", { amount: 1500, windowHours: 24 }, "warning", ["demo_channel_governance"]],
		["AI spend spike", "spend_spike", { percent: 50, windowHours: 24, minAmount: 50 }, "warning", ["demo_channel_governance"]],
		["Burst of blocked prompts", "guard_blocked", { count: 10, windowHours: 1, action: "either" }, "critical", ["demo_channel_security"]],
		["Collector silent for a day", "collector_silent", { hours: 24 }, "warning", ["demo_channel_security"]],
		["New AI tool or model", "first_seen", { what: "either", windowHours: 24 }, "info", ["demo_channel_governance"]],
		["Evaluation failures", "evaluation_failures", { count: 5, windowHours: 24 }, "warning", ["demo_channel_governance"]],
	];
	const alertRules = ruleSpecs.map(([name, type, params, severity, channelIds], i) => ({
		id: `demo_rule_${i + 1}`,
		organisationId: org,
		projectId: ids.projectId,
		databaseConfigId: cfg,
		name,
		type,
		params,
		severity,
		enabled: true,
		channelIds,
		cooldownMinutes: 60,
		createdAt: at((112 - i) * DAY),
	}));

	// SHIELD: ISO/IEC 42001 — the management system's records (compliance.js).
	const compliance = buildCompliance(world, ids, now, { risks, inventory, audit }, { signerKeyId: options.signerKeyId ?? null });
	// SHIELD: AI system impact assessments (impact.js), and the risk and alert they raised.
	const impact = buildImpactAssessments(world, ids, now, agentKey, lead);

	// Each seeded alert as its rule would have notified it: critical ones to
	// security on-call, the rest to the governance team, recorded as sent.
	// Nothing is emailed (the channels are on .example, and the delivery job
	// skips the demo organisation); this is so the inbox reads as the
	// customer's would rather than "Not sent to any channel".
	const rasp = raspAlerts(world, ids, now);
	// SHIELD: the rest of the night's records, and the alerts its incidents grouped.
	const platform = buildPlatformRecords(world, ids, now, { telemetry: options.telemetry || null, appKey: app, baseAlerts: rasp });
	// Every id carries the prefix: it is how the trickle tells them from what a job raised (platform-records.js).
	const allAlerts = [...alerts, ...compliance.alerts, ...intake.alerts, ...impact.alerts, ...rasp, ...platform.oncall.alerts].map((a) => (a.id.startsWith("demo_") ? a : { ...a, id: `demo_alert_${a.id}` }));
	const alertDeliveries = allAlerts.map((alert) => {
		const sentAt = new Date(new Date(alert.firedAt).getTime() + 40 * 1000);
		return {
			id: `demo_delivery_${alert.id}`,
			organisationId: org,
			alertEventId: alert.id,
			channelId: alert.severity === "critical" ? "demo_channel_security" : "demo_channel_governance",
			ruleId: null,
			action: "fire",
			sequence: 1,
			status: "sent",
			attempts: 1,
			nextAttemptAt: sentAt,
			responseStatus: 250,
			sentAt,
			createdAt: new Date(alert.firedAt),
		};
	});

	// SHIELD: the vendor billing connectors the demo's bills come from
	// (telemetry.js vendorData), as records, so Home and the Connectors page
	// list what Costs shows. Disabled: the scheduler never syncs them (they
	// hold no credentials, and the nightly reset writes their rows); their
	// last sync is the reset's.
	const connectors = [
		["openai", "openai_costs", "OpenAI API billing"],
		["anthropic", "anthropic_costs", "Anthropic API billing"],
		["bedrock", "aws_bedrock", "Amazon Bedrock billing"],
		["aws", "aws_costs", "AWS cloud costs"],
	].map(([slug, type, name]) => ({
		id: `spend:demo-${slug}`,
		category: "spend",
		type,
		name,
		environment: world.company.environment,
		organisationId: org,
		projectId: ids.projectId,
		settings: JSON.stringify({ syncHours: "24", lookbackDays: "31", backfill: false }),
		secretRef: null,
		status: "disabled",
		metadata: JSON.stringify({ category: "spend", lastSync: { at: new Date(now).toISOString(), ok: true, message: "Synced over 31 days." } }),
		createdAt: at(120 * DAY),
	}));
	// SHIELD: Microsoft 365 Copilot — its connector, and the subscription it
	// keeps with one seat per licence holder (m365-copilot.js).
	const m365 = m365CopilotRecords(world, ids, now, world.company.environment);
	connectors.push(m365.connector);
	subscriptions.push(m365.subscription);
	seats.push(...m365.seats);

	// SHIELD: agent authorization — owners, purposes and action scopes; the orders analyst's kill switch.
	const agentAuthorization = buildAgentAuthorization(world, ids, now);
	const scopedAgents = agents.map((a) => ({ ...a, ...(agentAuthorization.agentPatches[a.id] || {}) }));
	const scopedGrants = grants.map((g) => ({ ...g, ...(agentAuthorization.grantPatches[g.id] || {}) }));

	// SHIELD: oversight pages (oversight.js). Cases link to the night's own
	// telemetry when the seeder passes it (options.telemetry).
	const oversight = {
		cases: buildCases(world, ids, now, { telemetry: options.telemetry || null, findings, complianceFindings: compliance.findings, env: options.env || process.env }),
		vendors: buildVendors(world, ids, now, { appKey: app }),
		modelTesting: buildModelTesting(world, ids, now, { appKey: app }),
		inbound: buildInbound(world, ids, now),
		raspSettings: raspSettings(ids),
	};

	return {
		// SHIELD: repository scans (code-scans.js).
		codeScans: buildCodeScans(ids, now),
		connectors,
		subscriptions,
		seats,
		devices: [...devices, ...platform.edge.devices],
		budgets,
		alerts: allAlerts,
		alertDeliveries,
		alertChannels,
		alertRules,
		inventory,
		risks: [...risks, ...impact.risks],
		findings,
		analystCheckScan,
		toolResources,
		agents: scopedAgents,
		grants: scopedGrants,
		// SHIELD: agent authorization (agent-authorization.js).
		agentAuthorization: { profiles: agentAuthorization.profiles, decisions: agentAuthorization.decisions, elevations: agentAuthorization.elevations, reviews: agentAuthorization.reviews },
		audit: [...audit, ...compliance.audit, ...impact.audit],
		compliance,
		// SHIELD: AI intake — the requests and their steps (intake.js).
		intake: { requests: intake.requests, events: intake.events },
		// SHIELD: transports between development, staging and production (transports.js).
		transports: buildTransports(world, ids, now, { productionModels: [...APPROVED_MODEL_PATTERNS, ...intake.approvedModels.filter((m) => !APPROVED_MODEL_PATTERNS.includes(m))] }),
		impact: { assessments: impact.assessments, events: impact.events },
		// SHIELD: AI account identity (ai-accounts.js).
		aiAccounts: buildAiAccounts(world, ids, now),
		// SHIELD: agent data gateway (data-gateway.js).
		dataGateway: buildDataGatewayRecords(ids, now, { tokenHash: unusableTokenHash, userId: ids.userId }),
		// JSON arrays, as approved-models-policy.ts stores them. The business
		// tools' vendors are approved; consumer and unvetted tools (Mistral,
		// Vercel, Perplexity, local models) are left outside the list. The list
		// names models, so a model approved through an AI request was added at
		// its end (intake.js; intake/effects.ts planApprovedList).
		approvedModels: {
			databaseConfigId: cfg,
			enabled: true,
			providers: JSON.stringify(["openai", "anthropic", "google", "github", "cursor"]),
			models: JSON.stringify([...APPROVED_MODEL_PATTERNS, ...intake.approvedModels.filter((m) => !APPROVED_MODEL_PATTERNS.includes(m))]),
		},
		// Auto-evaluation is set up (the seeded evaluations are its results). No
		// cron job id and no key in the vault: nothing ever runs it or calls a
		// paid model for the demo.
		evaluationConfig: { id: "demo_eval_config", databaseConfigId: cfg, provider: "openai", model: "gpt-4o-mini", vaultId: "", auto: true, recurringTime: "*/30 * * * *", meta: "{}" },
		// SHIELD: central policy — the organisation's enforcement policy, as the
		// Policies page saves it: personal data masked in the browser and proxy,
		// coding agents blocked from sending secrets, prompt injection blocked for
		// coding agents, and use outside the approved list warned.
		enforcementPolicy: {
			organisationId: org,
			settings: JSON.stringify({
				"sensitive.all.default": "mask",
				"sensitive.coding_agents.default": "block",
				"sensitive.coding_agents.email": "off",
				"sensitive.coding_agents.phone": "off",
				"sensitive.coding_agents.iban": "off",
				"sensitive.coding_agents.ip_address": "off",
				aiWarnOverride: true,
				guardFailClosed: false,
				agentGuardFiles: true,
				injectionLlmCheck: false,
				editCostPatterns: "off",
				injectionMode: "block",
				gatewayInjectionMode: "warn",
				approvedModelsMode: "warn",
				editRules: [],
			}),
		},
		collectorPolicy: { databaseConfigId: cfg, browsingLevel: "domains", netObserve: true, agentGuard: "block", aiGuard: "mask", injectionMode: "block" },
		oversight,
		platform,
		securityOps: buildSecurityOps(world, ids, now, { telemetry: options.telemetry || null, env: options.env || process.env }),
		raspVulnerabilityStatuses: raspVulnerabilityStatuses(ids),
		coders: coders.length,
	};
}

/**
 * Refuses to run when a fixed demo id belongs to something that is not the demo.
 *
 * The demo organisation is recognised by who created it — the demo user, whose
 * id and reserved .invalid email nobody else can hold — never by its name or
 * slug, which say nothing about whose records a reset would delete.
 */
async function assertIdsAreDemo(prisma, ids) {
	const user = await prisma.user.findUnique({ where: { id: ids.userId } });
	if (user && user.email !== ids.userEmail) throw new Error(`User ${ids.userId} exists and is not the demo user; refusing to touch it`);
	const org = await prisma.organisation.findUnique({ where: { id: ids.organisationId } });
	if (org && org.createdByUserId !== ids.userId) {
		throw new Error(`Organization ${ids.organisationId} exists and was not created by the demo user ${ids.userId}; refusing to touch it. Check SHIELD360_DEMO_ORGANISATION_ID.`);
	}
	if (!org) {
		const squatter = await prisma.organisation.findUnique({ where: { slug: ids.organisationSlug } });
		if (squatter) throw new Error(`The slug "${ids.organisationSlug}" already belongs to organization ${squatter.id}; set SHIELD360_DEMO_ORGANISATION_SLUG to another value`);
	}
	const memberships = await prisma.organisationUser.findMany({ where: { userId: ids.userId } });
	const elsewhere = memberships.filter((m) => m.organisationId !== ids.organisationId);
	if (elsewhere.length) throw new Error("The demo user belongs to another organization; remove that membership first (the demo sign-in refuses this user until then)");
	const project = await prisma.project.findUnique({ where: { id: ids.projectId } });
	if (project && project.organisationId !== ids.organisationId) throw new Error(`Project ${ids.projectId} belongs to another organization; refusing`);
	const config = await prisma.databaseConfig.findUnique({ where: { id: ids.databaseConfigId } });
	if (config && config.projectId !== ids.projectId) throw new Error(`Database config ${ids.databaseConfigId} belongs to another project; refusing`);
	// SHIELD: transports — the development and staging environments' configs.
	for (const id of extraConfigIds(ids)) {
		const extra = await prisma.databaseConfig.findUnique({ where: { id } });
		if (extra && extra.projectId !== ids.projectId) throw new Error(`Database config ${id} belongs to another project; refusing`);
	}
	return { configExists: Boolean(config), config };
}

/** SHIELD: transports — the config ids of the demo's development and staging environments. */
function extraConfigIds(ids) {
	const env = environmentIds(ids);
	return [env.development, env.staging];
}

/**
 * SHIELD: transports — the sealed password for the development and staging
 * configs: the new one when the seeder just made one, else the one production
 * already holds (never unsealed here). Null when there is neither.
 */
async function extraConfigPassword(prisma, ids, credentials) {
	if (credentials.password) return sealSecret(credentials.password);
	const production = await prisma.databaseConfig.findUnique({ where: { id: ids.databaseConfigId }, select: { password: true, projectId: true } });
	return production && production.projectId === ids.projectId && production.password ? production.password : null;
}

/** The organisation, user, project and data source, created or kept. */
async function upsertCore(prisma, world, ids, credentials, admin) {
	const c = world.company;
	// SHIELD: the demo's colleague accounts. Refuse before writing anything if an
	// id already belongs to somebody else.
	const colleagues = demoColleagues(world);
	for (const colleague of colleagues) {
		const existing = await prisma.user.findUnique({ where: { id: colleague.id } });
		if (existing && existing.email !== colleague.email) throw new Error(`User ${colleague.id} exists and is not a demo colleague; refusing to touch it`);
	}
	await prisma.user.upsert({
		where: { id: ids.userId },
		create: { id: ids.userId, email: ids.userEmail, name: "Demo Visitor", hasCompletedOnboarding: true },
		update: { name: "Demo Visitor", hasCompletedOnboarding: true, password: null },
	});
	await prisma.organisation.upsert({
		where: { id: ids.organisationId },
		create: { id: ids.organisationId, name: c.name, slug: ids.organisationSlug, createdByUserId: ids.userId },
		update: { name: c.name, terminatedAt: null, deletionScheduledFor: null },
	});
	await prisma.project.upsert({
		where: { id: ids.projectId },
		create: { id: ids.projectId, organisationId: ids.organisationId, name: c.projectName, slug: c.projectSlug, isDefault: true },
		update: { name: c.projectName },
	});
	await prisma.projectEnvironment.upsert({
		where: { projectId_name: { projectId: ids.projectId, name: c.environment } },
		create: { projectId: ids.projectId, name: c.environment },
		update: {},
	});
	const membership = await prisma.organisationUser.upsert({
		where: { organisationId_userId: { organisationId: ids.organisationId, userId: ids.userId } },
		create: { organisationId: ids.organisationId, userId: ids.userId, role: ids.role, isCurrent: true, currentProjectId: ids.projectId },
		update: { role: ids.role, isCurrent: true, currentProjectId: ids.projectId },
	});
	await prisma.projectUser.upsert({
		where: { projectId_organisationUserId: { projectId: ids.projectId, organisationUserId: membership.id } },
		create: { projectId: ids.projectId, organisationUserId: membership.id, userId: ids.userId },
		update: {},
	});
	await upsertColleagues(prisma, ids, colleagues);
	if (credentials.password) {
		const password = sealSecret(credentials.password);
		await prisma.databaseConfig.upsert({
			where: { id: ids.databaseConfigId },
			create: { id: ids.databaseConfigId, name: "Default DB", environment: c.environment, host: admin.host, port: String(admin.port), database: credentials.database, username: credentials.username, password, projectId: ids.projectId, createdByUserId: ids.userId },
			update: { host: admin.host, port: String(admin.port), database: credentials.database, username: credentials.username, password },
		});
	}
	// SHIELD: transports — development and staging, on the project's one
	// database as a cloud project's environments are (provision.ts), so
	// transports have somewhere to come from. A demo whose production config
	// predates them (the reseed keeps its password, so none is passed in) gets
	// them too, sharing production's sealed credentials; otherwise Transports
	// says the project has one environment beside the seeded transports.
	const password = await extraConfigPassword(prisma, ids, credentials);
	if (password) {
		const env = environmentIds(ids);
		for (const [environment, id] of [["development", env.development], ["staging", env.staging]]) {
			await prisma.projectEnvironment.upsert({
				where: { projectId_name: { projectId: ids.projectId, name: environment } },
				create: { projectId: ids.projectId, name: environment },
				update: {},
			});
			await prisma.databaseConfig.upsert({
				where: { id },
				create: { id, name: `${environment[0].toUpperCase()}${environment.slice(1)} DB`, environment, host: admin.host, port: String(admin.port), database: credentials.database, username: credentials.username, password, projectId: ids.projectId, createdByUserId: ids.userId },
				update: { host: admin.host, port: String(admin.port), database: credentials.database, username: credentials.username, password },
			});
		}
	}
	// Access to anything outside the demo is removed: a config shared with the
	// demo user (its email is public) must not reach the next visitor.
	await prisma.databaseConfigUser.deleteMany({ where: { userId: ids.userId, databaseConfigId: { notIn: [ids.databaseConfigId, ...extraConfigIds(ids)] } } });
	await prisma.databaseConfigInvitedUser.deleteMany({ where: { email: ids.userEmail } });
	await prisma.organisationInvitedUser.deleteMany({ where: { email: ids.userEmail } });
	await prisma.databaseConfigUser.upsert({
		where: { databaseConfigId_userId: { databaseConfigId: ids.databaseConfigId, userId: ids.userId } },
		create: { databaseConfigId: ids.databaseConfigId, userId: ids.userId, isCurrent: true, canEdit: false, canDelete: false, canShare: false },
		update: { isCurrent: true },
	});
	for (const signal of ["traces", "logs", "metrics", "intelligence"]) {
		await prisma.telemetrySourceBinding.upsert({
			where: { projectId_signal_environment: { projectId: ids.projectId, signal, environment: c.environment } },
			create: { projectId: ids.projectId, signal, environment: c.environment, databaseConfigId: ids.databaseConfigId },
			update: { databaseConfigId: ids.databaseConfigId, sourceId: null },
		});
	}
	// SHIELD: transports — the visitor reads development and staging too (never current), with their routing.
	const env = environmentIds(ids);
	for (const [environment, id] of [["development", env.development], ["staging", env.staging]]) {
		if (!(await prisma.databaseConfig.findUnique({ where: { id } }))) continue;
		await prisma.databaseConfigUser.upsert({
			where: { databaseConfigId_userId: { databaseConfigId: id, userId: ids.userId } },
			create: { databaseConfigId: id, userId: ids.userId, isCurrent: false, canEdit: false, canDelete: false, canShare: false },
			update: { isCurrent: false },
		});
		for (const signal of ["traces", "logs", "metrics"]) {
			await prisma.telemetrySourceBinding.upsert({
				where: { projectId_signal_environment: { projectId: ids.projectId, signal, environment } },
				create: { projectId: ids.projectId, signal, environment, databaseConfigId: id },
				update: { databaseConfigId: id, sourceId: null },
			});
		}
	}
}

/**
 * SHIELD: the demo's colleague accounts (colleagues.js): upserted, never
 * deleted, members of the demo organisation and its project only, with no
 * password and no linked sign-in method.
 */
async function upsertColleagues(prisma, ids, colleagues) {
	for (const colleague of colleagues) {
		await prisma.user.upsert({
			where: { id: colleague.id },
			create: { id: colleague.id, email: colleague.email, name: colleague.name, hasCompletedOnboarding: true },
			update: { name: colleague.name, hasCompletedOnboarding: true, password: null },
		});
		// No way in: whatever a sign-in once linked, and any access outside the demo, goes.
		await prisma.account.deleteMany({ where: { userId: colleague.id } });
		await prisma.organisationUser.deleteMany({ where: { userId: colleague.id, organisationId: { not: ids.organisationId } } });
		const membership = await prisma.organisationUser.upsert({
			where: { organisationId_userId: { organisationId: ids.organisationId, userId: colleague.id } },
			create: { organisationId: ids.organisationId, userId: colleague.id, role: colleague.role, isCurrent: true, currentProjectId: ids.projectId },
			update: { role: colleague.role, isCurrent: true, currentProjectId: ids.projectId },
		});
		await prisma.projectUser.upsert({
			where: { projectId_organisationUserId: { projectId: ids.projectId, organisationUserId: membership.id } },
			create: { projectId: ids.projectId, organisationUserId: membership.id, userId: colleague.id },
			update: {},
		});
	}
}

/**
 * The audit log is append-only: a trigger refuses UPDATE and DELETE on
 * audit_events unless the transaction has set shield360.audit_purge, the
 * switch organisation deletion uses (lib/offboarding/deletion.ts). The demo's
 * reset purges only the demo organisation's own records, through the same
 * switch, set for this transaction alone (set_config(..., true)). Never call
 * auditEvent.deleteMany anywhere else.
 */
async function purgeDemoAuditEvents(tx, ids) {
	await tx.$queryRawUnsafe("SELECT set_config('shield360.audit_purge', 'on', true)");
	await tx.auditEvent.deleteMany({ where: { OR: [{ organisationId: ids.organisationId }, { databaseConfigId: ids.databaseConfigId }] } });
}

/**
 * Every demo-scoped table the reset clears, in the order it clears them:
 * children before the rows they point at. `where` names the demo's own rows
 * only. The audit log is not listed: it is purged on its own, through the
 * sanctioned switch (purgeDemoAuditEvents).
 */
const DEMO_TABLES = [
	// SHIELD: incidents and their alerts first, the rest beside their neighbors below (platform-records.js).
	...PLATFORM_TABLES,
	// SHIELD: security-ops.js — problems, playbooks, rules and the rest; each table names the demo only.
	...SECURITY_OPS_TABLES,
	{ model: "raspVulnerabilityStatus", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "alertEvent", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "analystFinding", where: (ids) => ({ organisationId: ids.organisationId }) },
	// SHIELD: the checks' last run, so its counts describe the findings seeded with it, not a run before the reset.
	{ model: "analystCheckScan", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "budget", where: (ids) => ({ organisationId: ids.organisationId }) },
	// SHIELD: agent data gateway — the try-it panel's access records go with the rest.
	{ model: "dataAccessRecord", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "dataAuthorization", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "dataDictionaryTable", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// SHIELD: data classification catalog — the organisation's entries.
	{ model: "dataClassification", where: (ids) => ({ organisationId: ids.organisationId }) },
	// SHIELD: agent authorization — decisions, reviews, elevations and profiles before the agents they name.
	{ model: "agentAuthorizationDecision", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "agentAccessReview", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "agentElevationRequest", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "agentAuthorizationProfile", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "agentGrant", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "agentIdentity", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "toolResource", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "subscriptionSeat", where: (ids) => ({ subscription: { databaseConfigId: ids.databaseConfigId } }) },
	{ model: "subscription", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "collectorDevice", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// SHIELD: AI account identity — the readings, and the organisation's approved accounts.
	{ model: "aiAccountIdentity", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "aiAccountSettings", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "collectorInstallKey", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "aPIKeys", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// SHIELD: ISO/IEC 42001 — reviews and audits before the findings they
	// link, findings before the risks they link.
	{ model: "managementReviewAction", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "managementReview", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "internalAuditConclusion", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "internalAudit", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "managementSystemSettings", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "complianceFindingEvent", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "complianceFinding", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// SHIELD: AI system impact assessments — steps before the versions they belong to.
	{ model: "impactAssessmentEvent", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "impactAssessment", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "controlStatusSnapshot", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "controlApplicability", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "evidencePackage", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// SHIELD: transports — steps before the transports, and any pin a release wrote in an environment.
	{ model: "transportEvent", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "transport", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "promptEnvironmentPin", where: (ids) => ({ databaseConfigId: { in: [ids.databaseConfigId, ...extraConfigIds(ids)] } }) },
	// SHIELD: AI intake — a request's steps before the request.
	{ model: "aiIntakeEvent", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "aiIntakeRequest", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "aiInventoryRecord", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// SHIELD: the inventory lifecycle starts again from the night's telemetry:
	// the seed's inventory scan baselines it (no alerts), rather than comparing
	// the new night's data with what the trickle left the day before.
	{ model: "aiInventoryObservation", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "aiRisk", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "approvedModelsPolicy", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "evaluationConfigs", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "enforcementPolicyOverride", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "enforcementPolicy", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "alertRule", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "alertChannel", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "collectorPolicy", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "analystSettings", where: (ids) => ({ organisationId: ids.organisationId }) },
	// SHIELD: the demo's vendor billing connectors (records.connectors).
	{ model: "connectorInstance", where: (ids) => ({ organisationId: ids.organisationId, projectId: ids.projectId, category: "spend" }) },
	// SHIELD: the demo's cloud metrics connection (security-ops.js).
	CLOUD_CONNECTION_TABLE,
	// SHIELD: oversight pages (oversight.js) — a case's steps and evidence before the case.
	{ model: "securityCaseEvent", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "securityCaseEvidence", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "securityCase", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "aiVendor", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "vendorProcurementStandard", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "modelValidation", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "modelMonitoringEntry", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "modelMaterialChange", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "modelValidationCadence", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "inboundAgentDecision", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "inboundAgentPolicy", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// SHIELD: the command center — each app's runtime protection settings.
	// SHIELD: repository scans; their findings and components go with them, and what a team decided about them.
	{ model: "codeScan", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "codeFindingStatus", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "raspSetting", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// Anything a visitor might have left half-made is gone too.
	{ model: "organisationInvitedUser", where: (ids) => ({ organisationId: ids.organisationId }) },
];

async function deleteRecords(tx, ids) {
	await purgeDemoAuditEvents(tx, ids);
	for (const table of DEMO_TABLES) await tx[table.model].deleteMany({ where: table.where(ids) });
}

/** Rows in batches, so one statement never carries tens of thousands of rows. */
async function createAll(tx, model, rows, size = 2000) {
	for (let i = 0; i < rows.length; i += size) await tx[model].createMany({ data: rows.slice(i, i + size) });
}

async function createRecords(tx, ids, records) {
	if (records.connectors) await createAll(tx, "connectorInstance", records.connectors);
	await createAll(tx, "subscription", records.subscriptions);
	await createAll(tx, "subscriptionSeat", records.seats);
	await createAll(tx, "collectorDevice", records.devices);
	await createAll(tx, "budget", records.budgets);
	await createAll(tx, "alertChannel", records.alertChannels);
	await createAll(tx, "alertRule", records.alertRules);
	await createAll(tx, "alertEvent", records.alerts);
	// Deleted with their alert (alertEvent cascades), so DEMO_TABLES needs no entry.
	await createAll(tx, "alertDelivery", records.alertDeliveries);
	await createAll(tx, "aiInventoryRecord", records.inventory);
	await createAll(tx, "aiRisk", records.risks);
	await createAll(tx, "analystFinding", records.findings);
	await createAll(tx, "toolResource", records.toolResources);
	await createAll(tx, "agentIdentity", records.agents);
	await createAll(tx, "agentGrant", records.grants);
	// SHIELD: agent data gateway — its agents before the authorizations naming them.
	if (records.dataGateway) {
		await createAll(tx, "agentIdentity", records.dataGateway.agents);
		await createAll(tx, "dataDictionaryTable", records.dataGateway.dictionary);
		await createAll(tx, "dataAuthorization", records.dataGateway.authorizations);
		await createAll(tx, "dataAccessRecord", records.dataGateway.accessRecords);
		// SHIELD: data classification catalog.
		if (records.dataGateway.classifications) await createAll(tx, "dataClassification", records.dataGateway.classifications);
	}
	// SHIELD: agent authorization — after every agent it names.
	if (records.agentAuthorization) {
		await createAll(tx, "agentAuthorizationProfile", records.agentAuthorization.profiles);
		await createAll(tx, "agentElevationRequest", records.agentAuthorization.elevations);
		await createAll(tx, "agentAccessReview", records.agentAuthorization.reviews);
		await createAll(tx, "agentAuthorizationDecision", records.agentAuthorization.decisions);
	}
	// SHIELD: repository scans — scans before their findings.
	if (records.codeScans) {
		await createAll(tx, "codeScan", records.codeScans.scans);
		await createAll(tx, "codeScanFinding", records.codeScans.findings);
		await createAll(tx, "codeScanComponent", records.codeScans.components);
		await createAll(tx, "codeFindingStatus", records.codeScans.statuses);
	}
	await createAll(tx, "auditEvent", records.audit);
	await tx.approvedModelsPolicy.create({ data: records.approvedModels });
	await tx.collectorPolicy.create({ data: records.collectorPolicy });
	await tx.enforcementPolicy.create({ data: records.enforcementPolicy });
	await tx.evaluationConfigs.create({ data: records.evaluationConfig });
	// The analyst is off in the demo: it calls a paid model on a schedule.
	await tx.analystSettings.create({ data: { organisationId: ids.organisationId, enabled: false } });
	// SHIELD: the checks' last run as it would have raised the seeded findings: nothing resolved by it.
	if (records.analystCheckScan) await tx.analystCheckScan.create({ data: records.analystCheckScan });
	// SHIELD: ISO/IEC 42001 — the management system's records (compliance.js).
	const c = records.compliance;
	if (c) {
		// SHIELD: and the NIST AI RMF statement.
		await createAll(tx, "controlApplicability", [...c.soa, ...(c.nistSoa ?? [])]);
		await createAll(tx, "controlStatusSnapshot", c.snapshots);
		await createAll(tx, "complianceFinding", c.findings);
		await createAll(tx, "complianceFindingEvent", c.findingEvents);
		await createAll(tx, "managementSystemSettings", [c.settings]);
		await createAll(tx, "internalAudit", c.audits);
		await createAll(tx, "internalAuditConclusion", c.conclusions);
		await createAll(tx, "managementReview", c.reviews);
		await createAll(tx, "managementReviewAction", c.reviewActions);
		await createAll(tx, "evidencePackage", c.evidencePackages);
	}
	// SHIELD: AI intake — requests before the steps that point at them.
	if (records.intake) {
		await createAll(tx, "aiIntakeRequest", records.intake.requests);
		await createAll(tx, "aiIntakeEvent", records.intake.events);
	}
	// SHIELD: transports before the steps that point at them (transports.js).
	if (records.transports) {
		await createAll(tx, "transport", records.transports.transports);
		await createAll(tx, "transportEvent", records.transports.events);
	}
	// SHIELD: AI account identity (ai-accounts.js).
	if (records.aiAccounts) {
		await tx.aiAccountSettings.create({ data: records.aiAccounts.settings });
		await createAll(tx, "aiAccountIdentity", records.aiAccounts.identities);
	}
	// SHIELD: AI system impact assessments (impact.js).
	if (records.impact) {
		await createAll(tx, "impactAssessment", records.impact.assessments);
		await createAll(tx, "impactAssessmentEvent", records.impact.events);
	}
	// SHIELD: oversight pages (oversight.js) and the apps' runtime protection settings.
	const o = records.oversight;
	if (o) {
		await createAll(tx, "securityCase", o.cases.cases);
		await createAll(tx, "securityCaseEvidence", o.cases.evidence);
		await createAll(tx, "securityCaseEvent", o.cases.events);
		await tx.vendorProcurementStandard.create({ data: o.vendors.standard });
		await createAll(tx, "aiVendor", o.vendors.vendors);
		await createAll(tx, "modelValidationCadence", o.modelTesting.cadences);
		await createAll(tx, "modelValidation", o.modelTesting.validations);
		await createAll(tx, "modelMaterialChange", o.modelTesting.changes);
		await createAll(tx, "modelMonitoringEntry", o.modelTesting.monitoring);
		await tx.inboundAgentPolicy.create({ data: o.inbound.policy });
		await createAll(tx, "inboundAgentDecision", o.inbound.decisions);
		await createAll(tx, "raspSetting", o.raspSettings);
	}
	// SHIELD: after the alerts and devices they point at (platform-records.js).
	if (records.platform) await createPlatformRecords(tx, createAll, records.platform);
	if (records.securityOps) await createSecurityOpsRecords(tx, createAll, records.securityOps);
	if (records.raspVulnerabilityStatuses) await createAll(tx, "raspVulnerabilityStatus", records.raspVulnerabilityStatuses);
}

/**
 * Deletes and recreates every demo-scoped governance record in one
 * interactive transaction: the audit purge switch lives only as long as the
 * transaction, and a reset that fails part-way leaves yesterday's demo as it
 * was rather than half empty.
 */
async function resetRecords(prisma, ids, records) {
	await prisma.$transaction(
		async (tx) => {
			await deleteRecords(tx, ids);
			await createRecords(tx, ids, records);
		},
		{ timeout: 180_000, maxWait: 30_000 }
	);
}

module.exports = { buildRecords, assertIdsAreDemo, upsertCore, extraConfigPassword, upsertColleagues, resetRecords, DEMO_TABLES, purgeDemoAuditEvents, APPROVED_MODEL_PATTERNS };
