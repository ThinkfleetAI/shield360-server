// SHIELD: the demo's command center — Northwind's six LLM applications with
// their runtime protection (RASP) and guard reports, as the SDK sends them.
//
// What the apps grid reads (lib/command/protection.ts, security.ts):
//   shield360_rasp_components  the packages each app runs, reported at start
//                              and daily: "runtime protection reporting"
//   shield360_guard_heartbeats which guards each app runs, every few minutes
//   shield360_rasp_events      attacks the SDK saw at a sink, blocked or
//                              monitored
//   rasp_setting (Postgres)    each app's mode
//
// The story: four apps are protected and quiet or blocking; contract-reviewer
// runs runtime protection in monitor mode and let two path-traversal attempts
// through, which wait for a decision; invoice-extractor's guards are all off
// and it has no runtime protection, so it shows as unprotected. Nothing here
// is anybody's real traffic: routes and packages are generic.
//
// The seed writes the last 28 days; the live trickle (live.js) keeps the
// heartbeats and the daily package report coming, so "last seen" stays
// inside the grid's 24-hour window between resets.

const { createHash } = require("node:crypto");
const { createRng } = require("./random");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Per app: runtime protection mode (null: SDK's RASP not installed) and the guard modes it reports. */
const APP_PROTECTION = {
	"support-assistant": { rasp: "block", guards: { pii: "block", secrets: "block", moderation: "warn" }, injection: true, framework: "fastapi" },
	"internal-search": { rasp: "block", guards: { pii: "warn", secrets: "block" }, injection: true, framework: "express" },
	"sales-email-drafter": { rasp: "block", guards: { pii: "block", secrets: "block" }, injection: true, framework: "express" },
	"analytics-copilot": { rasp: "block", guards: { pii: "block", secrets: "block" }, injection: true, framework: "fastapi" },
	"contract-reviewer": { rasp: "monitor", guards: { pii: "warn", secrets: "block" }, injection: true, framework: "fastapi" },
	"invoice-extractor": { rasp: null, guards: { pii: "off", secrets: "off" }, injection: false, framework: "fastapi" },
};

const SDK_VERSION = { python: "1.9.2", typescript: "1.9.1" };

const PACKAGES = {
	python: [
		["runtime", "python", "3.12.7"],
		["pypi", "fastapi", "0.115.6"],
		["pypi", "uvicorn", "0.32.1"],
		["pypi", "pydantic", "2.10.4"],
		["pypi", "openai", "1.58.1"],
		["pypi", "anthropic", "0.42.0"],
		["pypi", "sqlalchemy", "2.0.36"],
		["pypi", "httpx", "0.28.1"],
	],
	typescript: [
		["runtime", "node", "22.11.0"],
		["npm", "express", "4.21.2"],
		["npm", "openai", "4.77.0"],
		["npm", "@anthropic-ai/sdk", "0.33.1"],
		["npm", "pg", "8.13.1"],
		["npm", "zod", "3.24.1"],
	],
};

/**
 * The attacks the demo shows: [app, attack, rule, decision, sink, route, method, days ago, count].
 * Blocked probes on the customer-facing assistant and search; two path-traversal attempts that
 * contract-reviewer's monitor mode let through.
 */
const ATTACKS = [
	["support-assistant", "sql_injection", "sqli.userinput", "blocked", "sql.query", "/api/orders/lookup", "POST", 0.3, 3],
	["support-assistant", "ssrf", "ssrf.metadata", "blocked", "http.request", "/api/attachments/fetch", "POST", 1.2, 1],
	["support-assistant", "sql_injection", "sqli.model_output", "blocked", "sql.query", "/api/orders/lookup", "POST", 4.5, 2],
	["internal-search", "path_traversal", "path.traversal", "blocked", "fs.read", "/api/docs/file", "GET", 2.1, 2],
	["sales-email-drafter", "ssrf", "ssrf.internal", "blocked", "http.request", "/api/enrich/company", "POST", 9.4, 1],
	["contract-reviewer", "path_traversal", "path.traversal", "monitored", "fs.read", "/api/contracts/attachment", "GET", 0.6, 1],
	["contract-reviewer", "path_traversal", "path.sensitive", "monitored", "fs.read", "/api/contracts/attachment", "GET", 1.8, 1],
	// SHIELD: the rest of the decision queue, recent enough for its default window.
	["contract-reviewer", "sql_injection", "sqli.userinput", "monitored", "sql.query", "/api/contracts/search", "POST", 0.4, 2],
	["contract-reviewer", "ssrf", "ssrf.internal", "monitored", "http.request", "/api/contracts/import", "POST", 0.15, 1],
];

/**
 * SHIELD: attacks that keep arriving between resets, one every few hours, so
 * Command, the decision queue and the app's security tab have recent events:
 * [index into ATTACKS, every how many hours, offset in hours].
 */
const LIVE_ATTACKS = [
	[0, 5, 1],
	[3, 7, 2],
	[5, 3, 0],
	[6, 4, 2],
	[7, 6, 4],
];

/**
 * SHIELD: what the SDKs' passive analysis (sdk/rasp, "Passive IAST") found in
 * normal traffic: [app, rule, sink, input key, route, method, position, file:line].
 */
const VULNERABILITIES = [
	["support-assistant", "vuln.sql_concat", "sql.query", "body.reference", "/api/orders/lookup", "POST", "string", "src/orders/lookup.py:41"],
	["contract-reviewer", "vuln.path_from_input", "fs.read", "query.path", "/api/contracts/attachment", "GET", "segment", "src/contracts/files.py:73"],
	["sales-email-drafter", "vuln.ssrf_host", "http.request", "body.domain", "/api/enrich/company", "POST", "host", "src/drafts/enrich.ts:29"],
	["analytics-copilot", "vuln.code_eval", "code.eval", "body.expression", "/api/ask", "POST", "argument", "src/copilot/plot.py:118"],
	["internal-search", "vuln.path_from_input", "fs.read", "query.path", "/api/docs/file", "GET", "segment", "src/search/files.ts:52"],
	["contract-reviewer", "vuln.deser_input", "deserialize", "body.template", "/api/contracts/review", "POST", "data", "src/review/templates.py:37"],
];

/** How often a vulnerability is reported again; well inside the page's default window. */
const VULNERABILITY_EVERY_MS = 6 * HOUR;

const iso = (ms) => new Date(ms).toISOString();
const identity = (tenant) => ({ database_config_id: tenant, environment: "production" });
/** SHA-256 of route, sink, input key and rule, NUL-separated: the contract's fingerprint (lib/security/rasp/vulnerabilities.ts). */
const vulnerabilityFingerprint = (route, sink, inputKey, rule) => createHash("sha256").update([route, sink, inputKey, rule].join("\u0000")).digest("hex").slice(0, 32);
const languageOf = (world, service) => (world.applications.find((a) => a.service === service) || {}).language || "python";

/** One guard heartbeat of one app at `ts`. Kinds and modes only. */
function guardHeartbeatRow(world, tenant, service, ts) {
	const p = APP_PROTECTION[service];
	const language = languageOf(world, service);
	return {
		...identity(tenant),
		seen_at: iso(ts),
		app: service,
		modes: JSON.stringify(p.guards),
		enforcing: Object.values(p.guards).some((m) => m === "warn" || m === "block"),
		injection: p.injection,
		sdk_name: language === "typescript" ? "shield360-ts" : "shield360-py",
		sdk_version: SDK_VERSION[language],
	};
}

/** One app's daily package report at `ts` (only apps that run runtime protection report one). */
function componentRows(world, tenant, service, ts) {
	if (!APP_PROTECTION[service] || !APP_PROTECTION[service].rasp) return [];
	return PACKAGES[languageOf(world, service)].map(([ecosystem, name, version]) => ({ ...identity(tenant), seen_at: iso(ts), app: service, ecosystem, name, version }));
}

/** The seeded history: heartbeats every 15 minutes, packages daily and at each start, and the attacks. */
function buildAppProtectionTelemetry(world, { now, days, tenant }) {
	const rng = createRng(`${world.seed}:app-protection`);
	const heartbeats = [];
	const components = [];
	const start = now - days * DAY;
	for (const service of Object.keys(APP_PROTECTION)) {
		const offset = rng.int(1, 14) * MINUTE;
		for (let ts = start + offset; ts < now; ts += 15 * MINUTE) heartbeats.push(guardHeartbeatRow(world, tenant, service, ts));
		for (let ts = start + offset; ts < now; ts += DAY) components.push(...componentRows(world, tenant, service, ts));
		// The latest start, an hour or two ago.
		components.push(...componentRows(world, tenant, service, now - rng.int(40, 150) * MINUTE));
	}
	const events = ATTACKS.map((a, i) => attackRow(world, tenant, a, now - Math.round(a[7] * DAY) - i * 7 * MINUTE, rng.hex(24)));
	const vulnerabilities = [];
	for (let ts = now - 2 * DAY; ts < now; ts += VULNERABILITY_EVERY_MS) vulnerabilities.push(...vulnerabilityRows(world, tenant, ts, rng));
	return { shield360_guard_heartbeats: heartbeats, shield360_rasp_components: components, shield360_rasp_events: events, shield360_rasp_vulnerabilities: vulnerabilities };
}

/** One attack of ATTACKS as the SDK reports it. */
function attackRow(world, tenant, [app, attack, rule, decision, sink, route, method, , count], ts, eventId) {
	return {
		...identity(tenant),
		event_id: eventId,
		occurred_at: iso(ts),
		app,
		attack,
		rule,
		decision,
		mode: APP_PROTECTION[app].rasp || "monitor",
		sink,
		source: rule.endsWith("model_output") ? "model_output" : "request",
		input_key: method === "GET" ? "query.path" : "body.reference",
		route,
		method,
		framework: APP_PROTECTION[app].framework,
		cve: "",
		config_version: "2026.10.2",
		language: languageOf(world, app),
		snippet: "",
		count,
		target: "",
		sql_dialect: sink === "sql.query" ? "postgresql" : "",
	};
}

/** One report of every vulnerability at `ts`. */
function vulnerabilityRows(world, tenant, ts, rng) {
	return VULNERABILITIES.map(([app, rule, sink, inputKey, route, method, position, location]) => ({
		...identity(tenant),
		event_id: rng.hex(24),
		occurred_at: iso(ts),
		app,
		fingerprint: vulnerabilityFingerprint(route, sink, inputKey, rule),
		rule,
		sink,
		input_key: inputKey,
		route,
		method,
		framework: APP_PROTECTION[app].framework,
		language: languageOf(world, app),
		config_version: "2026.10.2",
		position,
		location,
		count: 1 + (ts % 3),
	}));
}

/** The live trickle's rows for a slice: a heartbeat per app every 15 minutes, each app's daily package report, and the occasional attack and vulnerability report. */
function liveAppProtectionRows(world, { from, to, tenant }) {
	const out = { shield360_guard_heartbeats: [], shield360_rasp_components: [], shield360_rasp_events: [], shield360_rasp_vulnerabilities: [] };
	const rng = createRng(`${world.seed}:app-protection:live:${to}`);
	for (const [index, everyHours, offsetHours] of LIVE_ATTACKS) {
		const every = everyHours * HOUR;
		const moment = Math.floor((to - offsetHours * HOUR) / every) * every + offsetHours * HOUR;
		if (moment > from && moment <= to) out.shield360_rasp_events.push(attackRow(world, tenant, ATTACKS[index], moment, rng.hex(24)));
	}
	const report = Math.floor(to / VULNERABILITY_EVERY_MS) * VULNERABILITY_EVERY_MS;
	if (report > from && report <= to) out.shield360_rasp_vulnerabilities.push(...vulnerabilityRows(world, tenant, report, rng));
	for (const service of Object.keys(APP_PROTECTION)) {
		const beat = Math.floor(to / (15 * MINUTE)) * 15 * MINUTE;
		if (beat > from && beat <= to) out.shield360_guard_heartbeats.push(guardHeartbeatRow(world, tenant, service, beat));
		const daily = Math.floor(to / DAY) * DAY + 5 * MINUTE;
		if (daily > from && daily <= to) out.shield360_rasp_components.push(...componentRows(world, tenant, service, daily));
	}
	return out;
}

/** Each protected app's runtime protection settings, as the settings page stores them. */
function raspSettings(ids) {
	return Object.entries(APP_PROTECTION)
		.filter(([, p]) => p.rasp)
		.map(([app, p]) => ({
			id: `demo_rasp_${app.replace(/-/g, "_")}`,
			databaseConfigId: ids.databaseConfigId,
			app,
			enabled: true,
			killSwitch: false,
			snippets: false,
			mode: p.rasp,
			attacks: {},
			updatedByUserId: ids.userId,
		}));
}

/**
 * The firing and recent alerts the attacks raised (lib/security/rasp/alerts.ts
 * shapes them: attributes.app names the app), so the command center counts
 * them against the app rather than "(no app name)".
 */
function raspAlerts(world, ids, now) {
	// As messages/en.ts words them (RASP_ALERT_TITLE / RASP_ALERT_BODY).
	const m = (label, app, blocked, count) => `${label} ${blocked ? "blocked" : "seen (monitor mode)"} in ${app}${count > 1 ? ` (${count.toLocaleString("en-US")} attempts)` : ""}`;
	const LABELS = { sql_injection: "SQL injection", ssrf: "Server-side request forgery", path_traversal: "Path traversal" };
	const picks = [
		[ATTACKS[0], "resolved"],
		[ATTACKS[3], "resolved"],
		[ATTACKS[5], "firing"],
	];
	return picks.map(([[app, attack, rule, decision, sink, route, , daysAgo, count], status], i) => {
		const firedAt = new Date(now - Math.round(daysAgo * DAY) + 40 * 1000);
		const blocked = decision === "blocked";
		return {
			id: `demo_alert_rasp_${i + 1}`,
			organisationId: ids.organisationId,
			projectId: ids.projectId,
			databaseConfigId: ids.databaseConfigId,
			kind: "rasp.attack",
			severity: blocked ? "warning" : "critical",
			title: m(LABELS[attack] || attack, app, blocked, count),
			body: `Rule ${rule} at ${sink} on ${route}. The input itself is never sent to Shield360.`,
			link: "/agents",
			dedupeKey: `demo:rasp:${app}:${attack}:${rule}:${decision}`,
			openKey: status === "resolved" ? null : `demo:rasp:${app}:${attack}:${rule}:${decision}`,
			attributes: { app, attack, rule, decision, count, sink, route },
			status,
			occurrences: count,
			firedAt,
			lastSeenAt: firedAt,
			resolvedAt: status === "resolved" ? new Date(firedAt.getTime() + 2 * HOUR) : null,
			acknowledgedAt: null,
			acknowledgedByEmail: null,
		};
	});
}

/** SHIELD: what the team decided about two of the reports (rasp_vulnerability_status). */
function raspVulnerabilityStatuses(ids) {
	const statusOf = (v) => (v[1] === "vuln.deser_input" ? ["fixed", "Replaced with a schema-checked template loader."] : v[1] === "vuln.ssrf_host" ? ["accepted_risk", "Outbound hosts are restricted at the network layer."] : null);
	return VULNERABILITIES.filter(statusOf).map((v, i) => {
		const [status, note] = statusOf(v);
		return { id: `demo_rasp_vuln_status_${i + 1}`, databaseConfigId: ids.databaseConfigId, fingerprint: vulnerabilityFingerprint(v[4], v[2], v[3], v[1]), status, note, updatedByUserId: ids.userId };
	});
}

module.exports = { APP_PROTECTION, ATTACKS, attackRow, buildAppProtectionTelemetry, liveAppProtectionRows, raspSettings, raspAlerts, raspVulnerabilityStatuses, guardHeartbeatRow };
