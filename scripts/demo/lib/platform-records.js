// SHIELD: the demo's Postgres records for the features shipped since the
// seeder last grew: Shield360 Edge's console, on-call and incidents, provider
// findings, the MCP gateway's workspace, uptime monitors, error issues, behavior
// findings, feature flags, and the NAIC datasets, program documents and tiering.
//
// Synthetic like the rest of the demo: Northwind people, reserved .example
// hosts, nothing that can reach anybody. Inert on purpose:
//   - monitors are enabled but their next check is days away, so the uptime
//     worker never probes a host; the trickle writes their checks instead;
//   - incidents have no next escalation, so the engine never pages;
//   - the on-call policy names only alert kinds that come from an SDK or a
//     probe, which the demo never receives, so no cron's alert opens an incident;
//   - the enrollment token and Edge's devices hold random hashes no token matches.
// Deterministic for a seed and time, except those hashes.

const { createHash, randomBytes } = require("node:crypto");
const { createRng } = require("./random");
const { demoColleagues } = require("./colleagues");
const { APP_ERRORS, CUSTOMER_NAMES } = require("./infra");
const { EDGE_INSTANCES, EDGE_ROUTES, EDGE_VERSION } = require("./runtime-security");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const sha = (value, length = 32) => createHash("sha256").update(value).digest("hex").slice(0, length);
const dayOnly = (ms) => {
	const d = new Date(ms);
	return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};

const lead = (world, dept) => world.people.find((p) => p.department === dept);

// --------------------------------------------------------------------- Edge

function buildEdge(ids, now) {
	const cfg = ids.databaseConfigId;
	const at = (ago) => new Date(now - ago);
	const devices = EDGE_INSTANCES.map((e, i) => ({
		id: `demo_edge_device_${i + 1}`,
		databaseConfigId: cfg,
		tokenHash: sha(randomBytes(32), 64),
		hostname: e.name,
		username: "",
		osType: "linux",
		arch: "amd64",
		collectorVersion: `edge/${EDGE_VERSION}`,
		kind: "edge",
		enrolledAt: at((40 + i * 9) * DAY),
		lastSeenAt: at(MINUTE),
	}));
	const instances = EDGE_INSTANCES.map((e, i) => ({
		id: `demo_edge_instance_${i + 1}`,
		databaseConfigId: cfg,
		deviceId: `demo_edge_device_${i + 1}`,
		enrollmentTokenId: "demo_edge_token_1",
		name: e.name,
		version: EDGE_VERSION,
		routes: EDGE_ROUTES.map((r) => ({ name: r.route, ai: false, vendor: "" })),
		health: "ok",
		policyVersion: "2026.11.1",
		counters: { requests: 1840220 - i * 91300, blocked: 3912 - i * 287, aiRequests: 0, aiBlocked: 0, budgetBlocked: 12 },
		enrolledAt: at((40 + i * 9) * DAY),
		lastHeartbeatAt: at(MINUTE),
	}));
	const token = { id: "demo_edge_token_1", databaseConfigId: cfg, name: "Production cluster", tokenHash: sha(randomBytes(32), 64), createdByUserId: ids.userId, expiresAt: new Date(now + 60 * DAY), lastUsedAt: at(31 * DAY), enrollCount: 2, createdAt: at(49 * DAY) };
	const blank = { enabled: null, mode: null, paranoiaLevel: null, inboundThreshold: null, rateLimit: null };
	const settings = {
		databaseConfigId: cfg,
		budgetLimitUsd: 250,
		budgetPeriod: "day",
		budgetKey: "header:authorization",
		updatedByUserId: ids.userId,
		// As lib/platform/edge/waf-settings.ts stores it, after the rules engine's import.
		waf: {
			defaults: { ...blank, enabled: true, mode: "block", paranoiaLevel: 1, inboundThreshold: 5, rateLimit: { requestsPerSecond: 50, burst: 100 } },
			routes: {
				contracts: { ...blank, mode: "monitor" },
				"storefront-chat": { ...blank, rateLimit: { requestsPerSecond: 20, burst: 40 } },
			},
			exclusions: [],
			rulePacks: [],
			// SHIELD: security rules engine — the lists and the exclusion are rules
			// of the rule set now (security-ops.js), as the import leaves them.
			access: { allow: [], deny: [] },
			deception: { action: "block", ttlMinutes: 60, paths: ["/admin/backup.zip", "/.env", "/wp-login.php"] },
			reputation: { threshold: 20, windowMinutes: 10, banMinutes: 60, action: "block" },
			feeds: [],
		},
	};
	return { devices, instances, tokens: [token], settings };
}

// ---------------------------------------------------------- on-call, incidents

/**
 * The on-call rotation, one escalation policy, and the incidents it opened:
 * one open, one acknowledged, two resolved with what fixed them remembered.
 * Each incident's alerts are seeded here too, naming their app.
 */
function buildIncidents(world, ids, now, { baseAlerts }) {
	const org = ids.organisationId;
	const project = ids.projectId;
	const at = (ago) => new Date(now - ago);
	const colleagues = demoColleagues(world);
	const engineer = colleagues.find((c) => c.person.department === "Engineering") || colleagues[0];
	const analyst = colleagues.find((c) => c.person.department === "Data Science") || colleagues[1];
	const support = colleagues.find((c) => c.person.department === "Customer Support") || colleagues[2];
	const participants = [engineer, analyst, support].map((c) => c.id);
	const schedule = {
		id: "demo_oncall_primary",
		organisationId: org,
		projectId: project,
		name: "Platform primary",
		timeZone: "America/Chicago",
		rotationStart: new Date(now - 60 * DAY),
		rotationDays: 7,
		participants,
		createdByUserId: ids.userId,
		createdAt: at(60 * DAY),
	};
	const policy = {
		id: "demo_policy_production",
		organisationId: org,
		projectId: project,
		name: "Production apps",
		enabled: true,
		// Only kinds the demo never raises by itself (see the top of this file).
		kinds: ["rasp.attack", "uptime.down"],
		minSeverity: "warning",
		services: [],
		groupBy: "service",
		groupWindowMinutes: 120,
		autoResolve: false,
		levels: [
			{ delayMinutes: 15, targets: [{ type: "schedule", id: schedule.id }] },
			{ delayMinutes: 30, targets: [{ type: "channel", id: "demo_channel_security" }] },
		],
		repeat: 1,
		createdByUserId: ids.userId,
		createdAt: at(58 * DAY),
	};
	const openRasp = baseAlerts.find((a) => a.id === "demo_alert_rasp_3");
	const alert = (id, kind, severity, title, status, ago, attributes, extra = {}) => ({
		id,
		organisationId: org,
		projectId: project,
		databaseConfigId: ids.databaseConfigId,
		kind,
		severity,
		title,
		body: "",
		dedupeKey: `demo:incident:${id}`,
		openKey: status === "resolved" ? null : `demo:incident:${id}`,
		attributes,
		status,
		occurrences: 1,
		firedAt: at(ago),
		lastSeenAt: at(Math.max(ago - 10 * MINUTE, MINUTE)),
		resolvedAt: status === "resolved" ? at(ago - HOUR) : null,
		acknowledgedAt: status === "acknowledged" ? at(ago - 20 * MINUTE) : null,
		acknowledgedByEmail: status === "acknowledged" ? engineer.email : null,
		...extra,
	});
	const alerts = [
		alert("demo_alert_incident_1", "uptime.down", "critical", "Invoice upload API is down", "acknowledged", 2 * HOUR, { monitor: "Invoice upload API", service: "invoice-extractor" }),
		alert("demo_alert_incident_2", "uptime.down", "critical", "Storefront chat is down", "resolved", 3 * DAY, { monitor: "Storefront chat", service: "support-assistant" }),
		alert("demo_alert_incident_3", "rasp.attack", "critical", "SQL injection seen (monitor mode) in analytics-copilot", "resolved", 9 * DAY, { app: "analytics-copilot", attack: "sql_injection" }),
	];
	const incident = (id, fields) => ({
		id,
		organisationId: org,
		projectId: project,
		policyId: policy.id,
		groupKey: `p:${policy.id}:s:${fields.service}`,
		openKey: fields.status === "resolved" ? null : `p:${policy.id}:s:${fields.service}`,
		// Never paged: the demo's incidents do not escalate.
		nextEscalationAt: null,
		notifications: 1,
		alertCount: 1,
		autoResolved: false,
		...fields,
	});
	const incidents = [
		incident("demo_incident_1", { title: "contract-reviewer: path traversal let through in monitor mode", service: "contract-reviewer", severity: "critical", status: "triggered", firstAlertId: openRasp.id, triggeredAt: openRasp.firedAt, lastAlertAt: openRasp.lastSeenAt }),
		incident("demo_incident_2", { title: "invoice-extractor: Invoice upload API is down", service: "invoice-extractor", severity: "critical", status: "acknowledged", firstAlertId: alerts[0].id, triggeredAt: alerts[0].firedAt, lastAlertAt: alerts[0].lastSeenAt, acknowledgedAt: alerts[0].acknowledgedAt, acknowledgedByUserId: engineer.id, acknowledgedByEmail: engineer.email }),
		incident("demo_incident_3", { title: "support-assistant: Storefront chat is down", service: "support-assistant", severity: "critical", status: "resolved", firstAlertId: alerts[1].id, triggeredAt: alerts[1].firedAt, lastAlertAt: alerts[1].lastSeenAt, acknowledgedAt: at(3 * DAY - 6 * MINUTE), acknowledgedByUserId: engineer.id, acknowledgedByEmail: engineer.email, resolvedAt: at(3 * DAY - HOUR), resolvedByUserId: engineer.id, resolvedByEmail: engineer.email }),
		incident("demo_incident_4", { title: "analytics-copilot: SQL injection seen in monitor mode", service: "analytics-copilot", severity: "critical", status: "resolved", firstAlertId: alerts[2].id, triggeredAt: alerts[2].firedAt, lastAlertAt: alerts[2].lastSeenAt, acknowledgedAt: at(9 * DAY - 12 * MINUTE), acknowledgedByUserId: analyst.id, acknowledgedByEmail: analyst.email, resolvedAt: at(9 * DAY - 2 * HOUR), resolvedByUserId: analyst.id, resolvedByEmail: analyst.email }),
	];
	const incidentAlerts = incidents.map((i) => ({ incidentId: i.id, alertEventId: i.firstAlertId, organisationId: org }));
	const incidentEvents = [];
	for (const i of incidents) {
		const push = (type, createdAt, fields = {}) => incidentEvents.push({ id: `demo_ievent_${incidentEvents.length + 1}`, incidentId: i.id, organisationId: org, type, actorType: "system", detail: {}, createdAt, ...fields });
		push("triggered", i.triggeredAt, { detail: { policy: policy.name } });
		push("notified", new Date(i.triggeredAt.getTime() + 20 * 1000), { detail: { level: 0 } });
		if (i.acknowledgedAt) push("acknowledged", i.acknowledgedAt, { actorType: "user", actorUserId: i.acknowledgedByUserId, actorEmail: i.acknowledgedByEmail });
		if (i.id === "demo_incident_2") push("note", new Date(i.acknowledgedAt.getTime() + 4 * MINUTE), { actorType: "user", actorUserId: engineer.id, actorEmail: engineer.email, message: "The load balancer health check fails after the 1.x rollout. Rolling back." });
		if (i.resolvedAt) push("resolved", i.resolvedAt, { actorType: "user", actorUserId: i.resolvedByUserId, actorEmail: i.resolvedByEmail });
	}
	const resolutions = [
		{ incident: incidents[2], fixKind: "rollback", note: "Rolled the chat service back one release; the connection pool setting in the new release was too low.", kinds: ["uptime.down"] },
		{ incident: incidents[3], fixKind: "config_change", note: "Moved SQL injection to block mode for analytics-copilot after confirming no false positives in a week of monitor mode.", kinds: ["rasp.attack"] },
	].map(({ incident: i, fixKind, note, kinds }) => ({
		id: `demo_resolution_${i.id}`,
		organisationId: org,
		projectId: project,
		incidentId: i.id,
		title: i.title,
		service: i.service,
		kinds,
		signals: [],
		signatures: [],
		severity: i.severity,
		fixKind,
		note,
		triggeredAt: i.triggeredAt,
		resolvedAt: i.resolvedAt,
		durationMinutes: Math.round((i.resolvedAt.getTime() - i.triggeredAt.getTime()) / MINUTE),
		resolvedByUserId: i.resolvedByUserId,
	}));
	return { schedule, policy, alerts, incidents, incidentAlerts, incidentEvents, resolutions };
}

/** What the monitoring provider reported (Alerts → Findings). */
function buildManagedFindings(ids, now) {
	const at = (ago) => new Date(now - ago);
	return [
		["high", "shadow_ai", "Personal ChatGPT plans still in use by finance staff", "Two finance laptops signed in with personal plans this week.", "Move both people to the Team workspace and block personal sign-in in the browser extension.", "open", 2 * DAY],
		["medium", "spend", "contract-reviewer could save about $200 a month on model choice", "Most Opus calls are short clause extractions that Sonnet handles equally well.", "Route calls under 2,000 tokens to Sonnet.", "acknowledged", 6 * DAY],
		["critical", "agents", "Agent grant wider than its use", "orders-analyst holds a tool it has never called.", "Narrow the grant at the next access review.", "resolved", 15 * DAY],
	].map(([severity, category, title, summary, recommendation, status, ago], i) => ({
		id: `demo_managed_${i + 1}`,
		organisationId: ids.organisationId,
		databaseConfigId: ids.databaseConfigId,
		providerKey: "northwind-msp",
		authorName: "Lakeshore Managed Security",
		severity,
		category,
		title,
		summary,
		recommendation,
		refs: {},
		status,
		statusChangedAt: status === "open" ? null : at(ago - DAY),
		externalId: `demo-${i + 1}`,
		createdAt: at(ago),
	}));
}

// ----------------------------------------------------------------- MCP gateway

function buildWorkspaces(ids, now) {
	return [
		{
			id: "demo_workspace_support",
			databaseConfigId: ids.databaseConfigId,
			name: "Customer support",
			slug: "customer-support",
			description: "What support agents may reach: the handbook, and nothing that writes.",
			instructions: "Answer from the handbook. Never ask for a customer's payment details.",
			tools: ["internal-docs.search", "internal-docs.get_page"],
			allAgents: false,
			agentIds: ["demo_agent_triage"],
			prompts: [],
			enabled: true,
			createdByUserId: ids.userId,
			createdAt: new Date(now - 21 * DAY),
		},
		{
			id: "demo_workspace_engineering",
			databaseConfigId: ids.databaseConfigId,
			name: "Engineering",
			slug: "engineering",
			description: "Pull requests and the orders replica for engineering agents.",
			instructions: "",
			tools: ["github.list_pull_requests", "github.get_pull_request", "orders-db.query"],
			allAgents: false,
			agentIds: ["demo_agent_release", "demo_agent_analyst"],
			prompts: [],
			enabled: true,
			createdByUserId: ids.userId,
			createdAt: new Date(now - 16 * DAY),
		},
	];
}

// -------------------------------------------------------------------- uptime

const MONITORS = [
	["Storefront chat", "support-assistant", "https://shop.northwind-demo.example/health", 180],
	["Search API", "internal-search", "https://search.northwind-demo.example/health", 95],
	["Contract review API", "contract-reviewer", "https://contracts.northwind-demo.example/health", 240],
	["Sales drafts API", "sales-email-drafter", "https://sales.northwind-demo.example/health", 160],
	["Analytics copilot", "analytics-copilot", "https://analytics.northwind-demo.example/health", 210],
	["Invoice upload API", "invoice-extractor", "https://invoices.northwind-demo.example/health", 300],
];

const CHECK_EVERY_MS = 5 * MINUTE;
/** Far past the next reset: the worker claims only monitors whose next check is due, so it never probes one. */
const NEVER_DUE_MS = 3 * DAY;

/** The down stretch the acknowledged incident is about: the last two hours of one monitor. */
const isDown = (name, ts, downFrom) => name === "Invoice upload API" && ts >= downFrom;

function uptimeCheck(id, monitorId, org, ts, ok, responseMs) {
	return { id, monitorId, organisationId: org, checkedAt: new Date(ts), ok, statusCode: ok ? 200 : 503, responseMs: ok ? responseMs : null, error: ok ? null : "status", region: "shield360" };
}

function buildUptime(world, ids, now) {
	const rng = createRng(`${world.seed}:uptime`);
	const org = ids.organisationId;
	const downFrom = now - 2 * HOUR;
	const monitors = [];
	const checks = [];
	const days = [];
	MONITORS.forEach(([name, service, url, ms], i) => {
		const id = `demo_monitor_${i + 1}`;
		const down = name === "Invoice upload API";
		monitors.push({
			id,
			organisationId: org,
			projectId: ids.projectId,
			name,
			service,
			url,
			intervalMinutes: 5,
			severity: "critical",
			checkTls: true,
			enabled: true,
			status: down ? "down" : "up",
			consecutiveFailures: down ? 24 : 0,
			downSince: down ? new Date(downFrom) : null,
			lastCheckedAt: new Date(now - MINUTE),
			nextCheckAt: new Date(now + NEVER_DUE_MS),
			lastStatusCode: down ? 503 : 200,
			lastResponseMs: down ? null : ms,
			lastError: down ? "The response status was not expected." : null,
			tlsExpiresAt: new Date(now + (60 + i * 11) * DAY),
			createdByUserId: ids.userId,
			createdAt: new Date(now - 70 * DAY),
		});
		for (let ts = now - DAY; ts <= now; ts += 15 * MINUTE) {
			const ok = !isDown(name, ts, downFrom);
			checks.push(uptimeCheck(`demo_check_${i + 1}_${checks.length}`, id, org, ts, ok, ms + rng.int(-20, 60)));
		}
		for (let d = 0; d < 30; d++) {
			const failures = d === 0 && down ? 24 : d === 3 && service === "support-assistant" ? 11 : 0;
			days.push({ monitorId: id, organisationId: org, day: dayOnly(now - d * DAY), checks: 288, failures, totalMs: BigInt((288 - failures) * ms), maxMs: ms * 3 });
		}
	});
	return { monitors, checks, days };
}

/** One check per monitor at a five-minute boundary, for the trickle. Status follows the seed. */
function liveUptimeChecks(ids, moment, monitors) {
	return monitors.map((m) => {
		const ok = m.status !== "down";
		const ms = (m.lastResponseMs || 200) + (moment % 41);
		return uptimeCheck(`demo_check_live_${m.id}_${moment}`, m.id, ids.organisationId, moment, ok, ms);
	});
}

// -------------------------------------------------------------- error issues

/** The issues the night's own exceptions make, with their real counts and last trace. */
function buildIssues(world, ids, telemetry) {
	const groups = new Map();
	for (const row of (telemetry && telemetry.otel_traces) || []) {
		if (!row["Events.Name"] || row["Events.Name"][0] !== "exception") continue;
		const attrs = row["Events.Attributes"][0];
		const key = `${row.ServiceName}\u0000${attrs["exception.type"]}\u0000${attrs["exception.message"]}`;
		const ts = Date.parse(row.Timestamp);
		const g = groups.get(key) || { service: row.ServiceName, type: attrs["exception.type"], message: attrs["exception.message"], count: 0, first: ts, last: ts, releases: new Set(), traceId: row.TraceId, spanId: row.SpanId };
		g.count += 1;
		g.first = Math.min(g.first, ts);
		if (ts >= g.last) Object.assign(g, { last: ts, traceId: row.TraceId, spanId: row.SpanId });
		g.releases.add(row.ResourceAttributes["service.version"]);
		groups.set(key, g);
	}
	return Array.from(groups.values())
		.sort((a, b) => b.count - a.count)
		.map((g, i) => {
			const known = APP_ERRORS[g.service].find((e) => e.type === g.type);
			const resolved = i === groups.size - 1;
			return {
				id: `demo_issue_${i + 1}`,
				organisationId: ids.organisationId,
				projectId: ids.projectId,
				databaseConfigId: ids.databaseConfigId,
				fingerprint: sha(`${g.service}\u0000${g.type}\u0000${g.message}`),
				source: "span",
				service: g.service,
				exceptionType: g.type,
				message: g.message,
				culprit: known.culprit,
				frames: known.frames.join(" | "),
				status: resolved ? "resolved" : "open",
				count: BigInt(g.count),
				firstSeen: new Date(g.first),
				lastSeen: new Date(g.last),
				releases: Array.from(g.releases).sort().slice(-20),
				lastTraceId: g.traceId,
				lastSpanId: g.spanId,
				resolvedAt: resolved ? new Date(g.last + HOUR) : null,
				resolvedByEmail: resolved ? lead(world, "Engineering").email : null,
			};
		});
}

// ------------------------------------------------------------ behavior engine

function buildBehavior(ids, now) {
	const at = (ago) => new Date(now - ago);
	return [
		["spike", "observability", "error_rate", "support-assistant", "", "warning", "open", 0.062, { expected: 0.014, spread: 0.006, baselineKind: "seasonal", baselinePoints: 96, score: 7.9, recent: [0.012, 0.015, 0.013, 0.021, 0.048, 0.062] }, 3 * HOUR],
		["spike", "observability", "latency_p95", "contract-reviewer", "", "warning", "open", 7420, { expected: 4100, spread: 420, baselineKind: "hourly", baselinePoints: 48, score: 7.9, recent: [4050, 4220, 4180, 5200, 6900, 7420] }, 5 * HOUR],
		["prediction", "observability", "ai_spend", "analytics-copilot", "", "warning", "open", 41.5, { threshold: 60, etaMinutes: 48, slopePerHour: 23, recent: [18, 22, 27, 31, 36, 41.5] }, 40 * MINUTE],
		["new_pattern", "observability", "log_pattern", "invoice-extractor", "demo-template-1", "info", "open", 14, { template: "retrying upstream call attempt=<num> route=<route>", occurrences: 14 }, 7 * HOUR],
		["drift", "observability", "latency_p50", "internal-search", "", "info", "acknowledged", 138, { expected: 96, spread: 11, baselineKind: "rolling", baselinePoints: 96, score: 3.8, recent: [97, 104, 112, 121, 130, 138] }, 11 * HOUR],
	].map(([kind, category, signal, entity, dimension, severity, status, value, evidence, ago], i) => ({
		id: `demo_behavior_${i + 1}`,
		organisationId: ids.organisationId,
		projectId: ids.projectId,
		databaseConfigId: ids.databaseConfigId,
		dedupeKey: `demo:behavior:${i + 1}`,
		kind,
		category,
		signal,
		entity,
		dimension,
		severity,
		status,
		value,
		evidence,
		occurrences: 1 + (i % 3) * 4,
		firstSeenAt: at(ago),
		lastSeenAt: at(MINUTE),
		alertedAt: null,
		alertedSeverity: null,
		statusChangedAt: status === "open" ? null : at(ago - HOUR),
	}));
}

// -------------------------------------------------------------- feature flags

function buildFlags(ids, now) {
	const at = (ago) => new Date(now - ago);
	const base = { organisationId: ids.organisationId, projectId: ids.projectId, databaseConfigId: ids.databaseConfigId, createdByUserId: ids.userId, updatedByUserId: ids.userId };
	const onOff = [{ key: "on", name: "On", value: true }, { key: "off", name: "Off", value: false }];
	const segments = [
		{ ...base, id: "demo_segment_pilot", key: "pilot-customers", name: "Pilot customers", description: "Customers who agreed to try new features first.", conditions: [{ attribute: "tenant", operator: "in", values: CUSTOMER_NAMES.slice(0, 2) }], createdAt: at(30 * DAY) },
		{ ...base, id: "demo_segment_internal", key: "internal-users", name: "Northwind staff", description: "Everyone signed in with a company account.", conditions: [{ attribute: "email", operator: "contains", values: ["@northwind-demo.example"] }], createdAt: at(44 * DAY) },
	];
	const flag = (id, key, name, description, on, fallthrough, rules, appName, ago, extra = {}) => ({
		...base,
		id,
		key,
		name,
		description,
		type: "boolean",
		variations: onOff,
		offVariation: "off",
		on,
		rules,
		fallthrough,
		salt: sha(key, 16),
		appName,
		version: 3,
		createdAt: at(ago),
		...extra,
	});
	const flags = [
		flag("demo_flag_haiku", "summarize-with-haiku", "Summarize with the cheaper model", "Support summaries through Haiku instead of the default model.", true, { rollout: { bucketBy: "tenant", weights: [{ variation: "on", weight: 50000 }, { variation: "off", weight: 50000 }] } }, [], "support-assistant", 18 * DAY),
		flag("demo_flag_redline", "contract-redline-v2", "Contract redlines, version 2", "The new redline view, for pilot customers first.", true, { variation: "off" }, [{ id: "pilot", description: "Pilot customers get it", conditions: [{ attribute: "segment", operator: "in_segment", values: ["pilot-customers"] }], serve: { variation: "on" } }], "contract-reviewer", 12 * DAY),
		flag("demo_flag_search", "search-reranker", "Rerank search results", "A second pass over the top results.", true, { variation: "on" }, [], "internal-search", 34 * DAY),
		flag("demo_flag_followup", "draft-follow-ups", "Draft follow-up emails", "Waiting on Sales' review.", false, { variation: "off" }, [], "sales-email-drafter", 5 * DAY),
		flag("demo_flag_sql", "copilot-sql-preview", "Show generated SQL", "Staff can see the SQL behind an answer.", true, { variation: "off" }, [{ id: "staff", description: "Northwind staff", conditions: [{ attribute: "segment", operator: "in_segment", values: ["internal-users"] }], serve: { variation: "on" } }], "analytics-copilot", 26 * DAY),
	];
	const versions = flags.flatMap((f) => [
		{ id: `${f.id}_v1`, flagId: f.id, version: 1, change: "created", snapshot: { key: f.key, on: false }, changedByUserId: ids.userId, comment: "", createdAt: f.createdAt },
		{ id: `${f.id}_v3`, flagId: f.id, version: 3, change: f.on ? "enabled" : "updated", snapshot: { key: f.key, on: f.on }, changedByUserId: ids.userId, comment: f.on ? "Reviewed in the weekly release meeting." : "", createdAt: at(2 * DAY) },
	]);
	const experiments = [
		{
			organisationId: ids.organisationId,
			projectId: ids.projectId,
			databaseConfigId: ids.databaseConfigId,
			id: "demo_experiment_haiku",
			flagId: "demo_flag_haiku",
			name: "Cheaper summaries without more errors",
			hypothesis: "Haiku summaries cost less and fail no more often than the default model.",
			metric: { kind: "error_rate", direction: "decrease" },
			controlVariation: "off",
			minSample: 100,
			status: "running",
			startedAt: at(6 * DAY),
			createdByUserId: ids.userId,
			createdAt: at(6 * DAY),
		},
	];
	return { flags, versions, segments, experiments };
}

// ----------------------------------------------------- datasets, AIS program

function buildGovernanceRegister(world, ids, now, { appKey }) {
	const at = (ago) => new Date(now - ago);
	const cfg = ids.databaseConfigId;
	const org = ids.organisationId;
	const legal = demoColleagues(world).find((c) => c.person.department === "Legal");
	const datasets = [
		["Support conversations 2026", "rag", "Past support tickets used to ground the support assistant's answers.", "internal", "Zendesk export", "Contract", "contract", ["customer_data"], ["email", "phone"], "approved", "support-assistant", true],
		["Contract clause library", "evaluation", "Reviewed clauses that score the contract reviewer each month.", "internal", "Legal document store", "Internal", "legitimate_interests", ["confidential"], [], "approved", "contract-reviewer", false],
		["Invoice samples", "fine_tuning", "Labeled invoices for the extraction model.", "vendor", "Lakeshore Data Services", "Vendor agreement LD-2041", "contract", ["financial"], ["bank_account"], "approved", "invoice-extractor", false],
		["Synthetic sales emails", "evaluation", "Generated emails to test the drafter's tone.", "synthetic", "Generated in house", "Internal", null, [], [], "proposed", "sales-email-drafter", false],
	].map(([name, purpose, description, sourceType, origin, license, legalBasis, dataClasses, sensitiveKinds, status, service, npi], i) => ({
		id: `demo_dataset_${i + 1}`,
		databaseConfigId: cfg,
		name,
		purpose,
		description,
		ownerUserId: legal ? legal.id : ids.userId,
		sourceType,
		origin,
		collectionMethod: sourceType === "synthetic" ? "Generated" : "Export from the system of record",
		collectedFrom: at((240 + i * 30) * DAY),
		collectedTo: at((14 + i * 10) * DAY),
		license,
		legalBasis,
		dataClasses,
		sensitiveKinds,
		quality: { relevance: "Reviewed against current products.", representativeness: "All regions and plans.", errors: "Sampled monthly." },
		preparation: "De-duplicated; personal data masked before use.",
		qualityExaminedAt: at((20 + i * 7) * DAY),
		retention: "24 months",
		version: `2026.${i + 1}`,
		checksum: sha(name, 64),
		location: `s3://northwind-demo-datasets/${name.toLowerCase().replace(/\s+/g, "-")}`,
		privacyNotice: npi ? "Customer privacy notice, section 4" : "",
		npiPresent: npi,
		status,
		proposedByUserId: ids.userId,
		approvedByUserId: status === "approved" && legal ? legal.id : null,
		approvedAt: status === "approved" ? at((30 + i * 5) * DAY) : null,
		createdByUserId: ids.userId,
		createdAt: at((90 + i * 12) * DAY),
		__service: service,
	}));
	const datasetSystems = datasets.map((d, i) => ({ id: `demo_dataset_system_${i + 1}`, datasetId: d.id, databaseConfigId: cfg, assetKey: appKey(d.__service), assetName: d.__service }));
	const datasetEvents = datasets.flatMap((d, i) => [
		{ id: `demo_dataset_event_${i + 1}_1`, datasetId: d.id, databaseConfigId: cfg, action: "create", fromStatus: null, toStatus: "proposed", actorUserId: ids.userId, createdAt: d.createdAt },
		...(d.status === "approved" ? [{ id: `demo_dataset_event_${i + 1}_2`, datasetId: d.id, databaseConfigId: cfg, action: "approve", fromStatus: "proposed", toStatus: "approved", actorUserId: d.approvedByUserId, createdAt: d.approvedAt }] : []),
	]);
	const committees = [{ id: "demo_ais_committee", organisationId: org, name: "AI Governance Committee", kind: "management_committee", charter: "Oversees AI use, approves policy, reports to the board each quarter.", members: [], meetingCadence: "Monthly", boardReporting: "quarterly", lastBoardReportOn: dayOnly(now - 40 * DAY), createdByUserId: ids.userId, createdAt: at(200 * DAY) }];
	const documents = [
		["program", "AI Systems Program", "2.0", "All AI systems Northwind builds or buys.", 12],
		["ai_use_policy", "AI Use Policy", "1.3", "How staff may use AI tools.", 12],
		["vendor_procurement", "AI Vendor Procurement Standard", "1.1", "Due diligence for AI vendors.", 12],
		["model_risk", "Model Risk Standard", "1.0", "Testing and monitoring of models.", 12],
	].map(([kind, title, version, governs, months], i) => ({
		id: `demo_ais_document_${i + 1}`,
		organisationId: org,
		seriesId: `demo_ais_series_${i + 1}`,
		kind,
		title,
		version,
		status: "adopted",
		adoptedOn: dayOnly(now - (120 + i * 20) * DAY),
		approvedByBody: "committee",
		approvedByName: "AI Governance Committee",
		approvedByCommitteeId: "demo_ais_committee",
		governs,
		reviewFrequencyMonths: months,
		nextReviewOn: dayOnly(now + (200 - i * 20) * DAY),
		lastReviewedOn: dayOnly(now - (120 + i * 20) * DAY),
		location: `https://docs.northwind-demo.example/policies/${kind}`,
		createdByUserId: ids.userId,
		createdAt: at((130 + i * 20) * DAY),
	}));
	const tiering = (autonomy, reversibility, volume, dataSensitivity, vendorDependence) => ({ autonomy, reversibility, volume, dataSensitivity, vendorDependence, financialExposure: null });
	const profiles = [
		["support-assistant", "Answers customers' questions in the storefront chat.", "augment", true, tiering("bounded", "reversible", "high", "consumer", "partial"), "moderate"],
		["contract-reviewer", "Flags risky clauses for Legal to review.", "support", false, tiering("none", "hard", "low", "sensitive", "partial"), "moderate"],
		["invoice-extractor", "Reads invoices into the finance system.", "automate", false, tiering("bounded", "reversible", "moderate", "consumer", "partial"), "low"],
	].map(([service, description, decisionRole, consumer, levels, residual], i) => ({
		id: `demo_ai_profile_${i + 1}`,
		databaseConfigId: cfg,
		assetKey: appKey(service),
		registered: true,
		kind: "system",
		name: service,
		description,
		operationAreas: ["customer_service"],
		linesOfBusiness: [],
		modelTypes: ["generative"],
		decisionRole,
		directConsumerImpact: consumer,
		version: "",
		productionStatus: "production",
		development: "internal",
		humanInLoop: true,
		limitations: "Answers are reviewed by a person before they affect a customer's account.",
		tiering: levels,
		residualRisk: residual,
		residualRationale: "Human review and the guards reduce the inherent risk.",
		createdByUserId: ids.userId,
		updatedByUserId: ids.userId,
	}));
	return { datasets: datasets.map(({ __service, ...d }) => d), datasetSystems, datasetEvents, committees, documents, profiles };
}

/** Everything this module adds, built without a database. */
function buildPlatformRecords(world, ids, now, { telemetry, appKey, baseAlerts }) {
	const edge = buildEdge(ids, now);
	const incidents = buildIncidents(world, ids, now, { baseAlerts });
	return {
		edge,
		oncall: incidents,
		managedFindings: buildManagedFindings(ids, now),
		workspaces: buildWorkspaces(ids, now),
		uptime: buildUptime(world, ids, now),
		issues: buildIssues(world, ids, telemetry),
		behavior: buildBehavior(ids, now),
		flags: buildFlags(ids, now),
		register: buildGovernanceRegister(world, ids, now, { appKey }),
	};
}

/** Deleted before the rows they point at, by DEMO_TABLES' order (postgres.js). */
const PLATFORM_TABLES = [
	// Incidents take their alerts, timeline and pages with them; schedules their overrides.
	{ model: "incident", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "incidentResolution", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "escalationPolicy", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "onCallSchedule", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "managedFinding", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "edgeInstance", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "edgeEnrollmentToken", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "edgeSettings", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "gatewayWorkspace", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// A monitor takes its checks and days.
	{ model: "uptimeMonitor", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "errorIssue", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "behaviorFinding", where: (ids) => ({ organisationId: ids.organisationId }) },
	// A flag takes its versions, schedules, automations and experiments.
	{ model: "featureFlag", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "featureFlagSegment", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// A dataset takes its systems, events, elements and fields.
	{ model: "aiDataset", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "aisProgramDocument", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "aisCommittee", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "aiSystemProfile", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
];

async function createPlatformRecords(tx, createAll, p) {
	await createAll(tx, "edgeEnrollmentToken", p.edge.tokens);
	await createAll(tx, "edgeInstance", p.edge.instances);
	await tx.edgeSettings.create({ data: p.edge.settings });
	await tx.onCallSchedule.create({ data: p.oncall.schedule });
	await tx.escalationPolicy.create({ data: p.oncall.policy });
	await createAll(tx, "incident", p.oncall.incidents);
	await createAll(tx, "incidentAlert", p.oncall.incidentAlerts);
	await createAll(tx, "incidentEvent", p.oncall.incidentEvents);
	await createAll(tx, "incidentResolution", p.oncall.resolutions);
	await createAll(tx, "managedFinding", p.managedFindings);
	await createAll(tx, "gatewayWorkspace", p.workspaces);
	await createAll(tx, "uptimeMonitor", p.uptime.monitors);
	await createAll(tx, "uptimeCheck", p.uptime.checks);
	await createAll(tx, "uptimeDay", p.uptime.days);
	await createAll(tx, "errorIssue", p.issues);
	await createAll(tx, "behaviorFinding", p.behavior);
	await createAll(tx, "featureFlagSegment", p.flags.segments);
	await createAll(tx, "featureFlag", p.flags.flags);
	await createAll(tx, "featureFlagVersion", p.flags.versions);
	await createAll(tx, "featureFlagExperiment", p.flags.experiments);
	await createAll(tx, "aisCommittee", p.register.committees);
	await createAll(tx, "aisProgramDocument", p.register.documents);
	await createAll(tx, "aiDataset", p.register.datasets);
	await createAll(tx, "aiDatasetSystem", p.register.datasetSystems);
	await createAll(tx, "aiDatasetEvent", p.register.datasetEvents);
	await createAll(tx, "aiSystemProfile", p.register.profiles);
}

/**
 * Keeps the demo inside the story it tells: run by the seed once its jobs have
 * finished, and by the trickle. The app's scheduled jobs treat the demo like
 * any customer, and raise alerts from its telemetry through the day; none of
 * them is delivered, but they pile up in the inbox and the command center, and
 * none of them names an app the story knows. Every alert the seed did not
 * write (ids prefixed demo_) is removed. Demo organization only.
 */
async function removeUnseededAlerts(prisma, ids) {
	const where = { organisationId: ids.organisationId, NOT: { id: { startsWith: "demo_" } } };
	const kinds = await prisma.alertEvent.groupBy({ by: ["kind"], where, _count: { _all: true } });
	if (!kinds.length) return { removed: 0, kinds: {} };
	const { count } = await prisma.alertEvent.deleteMany({ where });
	return { removed: count, kinds: Object.fromEntries(kinds.map((k) => [k.kind, k._count._all])) };
}

/**
 * The trickle's Postgres writes, every five minutes: the Edge instances'
 * heartbeat, each uptime monitor's check, and the seeded behavior findings kept
 * open (the engine resolves one it has not seen again).
 */
async function refreshLiveRecords(prisma, ids, now) {
	const seen = new Date(now);
	const instances = await prisma.edgeInstance.findMany({ where: { databaseConfigId: ids.databaseConfigId }, select: { deviceId: true } });
	await prisma.edgeInstance.updateMany({ where: { databaseConfigId: ids.databaseConfigId }, data: { lastHeartbeatAt: seen } });
	if (instances.length) await prisma.collectorDevice.updateMany({ where: { databaseConfigId: ids.databaseConfigId, id: { in: instances.map((i) => i.deviceId) } }, data: { lastSeenAt: seen } });
	const moment = Math.floor(now / CHECK_EVERY_MS) * CHECK_EVERY_MS;
	const monitors = await prisma.uptimeMonitor.findMany({ where: { organisationId: ids.organisationId, id: { startsWith: "demo_" } } });
	if (monitors.length) {
		await prisma.uptimeCheck.createMany({ data: liveUptimeChecks(ids, moment, monitors), skipDuplicates: true });
		await prisma.uptimeMonitor.updateMany({ where: { id: { in: monitors.map((m) => m.id) } }, data: { lastCheckedAt: seen } });
	}
	await prisma.behaviorFinding.updateMany({ where: { organisationId: ids.organisationId, id: { startsWith: "demo_" }, status: { not: "acknowledged" } }, data: { status: "open", lastSeenAt: seen } });
}

module.exports = { buildPlatformRecords, createPlatformRecords, PLATFORM_TABLES, removeUnseededAlerts, refreshLiveRecords, liveUptimeChecks, CHECK_EVERY_MS, MONITORS, NEVER_DUE_MS };
