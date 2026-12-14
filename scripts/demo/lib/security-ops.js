// SHIELD: the demo's records for the screens shipped since the seeder last
// grew, so marketing captures have something to show:
//
//   Security → Rules            the rule set: the old Edge lists and one RASP
//                               custom rule as the import leaves them, then
//                               rules people wrote, with hits in the last day
//   Security → Bot Check        one site and its verdicts
//   Security → Respond          playbooks made from the templates, one dry run
//   Security → Threat intel     a manual list whose addresses Edge has seen
//   Security → Risk             scores for the networks, an app and an agent
//   Engineering → Problems      one open problem behind an incident, one closed
//   Engineering → Traces        a saved funnel over the support reply flow
//   Engineering → Infrastructure  an AWS account's CloudWatch resources
//   Settings → Usage            the usage meter and one ingest cap
//   Security → Cases            a case about the scanner network, with its attack story
//   Engineering → Dashboards    a query dashboard with every newer panel type
//
// Synthetic like the rest of the demo: reserved .example hosts, documentation
// address ranges (RFC 5737), AWS's documentation account (123456789012), and
// nothing that can act:
//   - playbooks run in dry run, and the one that could contain is disabled;
//   - no threat-intel feed is seeded (a feed would be fetched), only a
//     manual list;
//   - the cloud connection is paused and holds no credentials, so nothing is
//     ever pulled; its series are written here;
//   - the Bot Check site's secret is random and thrown away;
//   - the ingest cap is enforced only where telemetry enters, which the demo's
//     telemetry never does (the seed and trickle write it directly).
// Deterministic for a seed and time, except the random key hashes.
//
// Every row names the demo's own organization, project or data source, so
// the reset (postgres.js DEMO_TABLES) clears exactly these.

const { createHash, randomBytes } = require("node:crypto");
const { createRng } = require("./random");
const { demoColleagues } = require("./colleagues");
const { EDGE_ROUTES, edgeSpan } = require("./runtime-security");
const { attackRow } = require("./app-protection");
const { sealSecret } = require("../../../prisma/encrypted-value");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const sha = (value) => createHash("sha256").update(value).digest("hex");

/** As lib/platform/collector/enforcement-settings.ts canonicalSettingsJson: keys sorted at every depth. */
function canonicalJson(value) {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

/** As lib/security/rules/store.ts ruleSetHash: the rules without their change stamps, and the groups. */
const ruleContent = (r) => ({ id: r.id, name: r.name, enabled: r.enabled, threat: r.threat, source: r.source, target: r.target, action: r.action, enforcedAt: r.enforcedAt, note: r.note });
const ruleSetHash = (set) => sha(canonicalJson({ rules: set.rules.map(ruleContent), groups: set.groups }));

// ------------------------------------------------------------------ rules

/**
 * What the demo's Edge settings held before the rules engine (they used to
 * sit in edge_settings.waf; platform-records.js now stores those lists empty,
 * as the import leaves them) and the one RASP custom rule Northwind had.
 */
const LEGACY_EDGE = {
	allow: ["198.18.4.0/24"],
	deny: ["203.0.113.14", "203.0.113.0/24", "198.51.100.23"],
	exclusions: [{ id: "demo-exclusion-1", route: "internal-search", rules: [942100], pathPrefix: "/api/search", targets: ["ARGS:q"], note: "Search terms can look like SQL." }],
};
const IMPORTED_RASP_RULE = {
	id: "block-export-scrapers",
	name: "Block bulk export scrapers",
	// The SDK's expression language (lib/security/rasp/rule-expr.ts).
	expression: 'request.path.startsWith("/api/export") && request.headers["user-agent"].contains("python-requests")',
	action: "block",
	apps: ["internal-search"],
};

const target = (apps = [], paths = [], methods = []) => ({ apps, paths, methods });
const any = { kind: "any" };

/** The rule set, as import.ts writes it and then as people changed it: two versions. */
function buildRuleSet(ids, now, people) {
	const importedAt = iso(now - 21 * DAY);
	const stamp = (at, by) => ({ changedAt: at, changedByUserId: by });
	const imported = [
		{
			id: IMPORTED_RASP_RULE.id,
			name: IMPORTED_RASP_RULE.name,
			enabled: true,
			threat: { kind: "rasp_expression", expression: IMPORTED_RASP_RULE.expression, raspId: IMPORTED_RASP_RULE.id },
			source: any,
			target: target([...IMPORTED_RASP_RULE.apps]),
			action: { type: IMPORTED_RASP_RULE.action },
			enforcedAt: "rasp",
			note: "",
			...stamp(importedAt, null),
		},
		// The names import.ts gives them (messages/en.ts SR_IMPORTED_NAMES).
		{ id: "edge-deny-list", name: "Edge deny list", enabled: true, threat: { kind: "edge_entry", entry: { type: "access", list: "deny", cidrs: [...LEGACY_EDGE.deny] } }, source: any, target: target(), action: { type: "block" }, enforcedAt: "edge", note: "", ...stamp(importedAt, null) },
		{ id: "edge-allow-list", name: "Edge trusted list", enabled: true, threat: { kind: "edge_entry", entry: { type: "access", list: "allow", cidrs: [...LEGACY_EDGE.allow] } }, source: any, target: target(), action: { type: "allow" }, enforcedAt: "edge", note: "", ...stamp(importedAt, null) },
		{ id: "edge-exclusions", name: "Edge rule exclusions", enabled: true, threat: { kind: "edge_entry", entry: { type: "exclusions", exclusions: LEGACY_EDGE.exclusions.map(({ id: _id, ...e }) => ({ ...e, rules: [...e.rules], targets: [...e.targets] })) } }, source: any, target: target(), action: { type: "disable" }, enforcedAt: "edge", note: "", ...stamp(importedAt, null) },
	];
	const editedAt = iso(now - 6 * DAY);
	const by = people.security.id;
	const written = [
		{ id: "allow-health-checks", name: "Let load balancer health checks through", enabled: true, threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["198.18.4.0/24"] }, target: target([], ["/health"], ["GET"]), action: { type: "allow" }, enforcedAt: "auto", note: "Above the blocks, so a probe is never refused.", ...stamp(editedAt, by) },
		{ id: "block-sqli-storefront", name: "Block SQL injection on the storefront", enabled: true, threat: { kind: "attack", category: "sql_injection" }, source: any, target: target(["support-assistant"]), action: { type: "block" }, enforcedAt: "auto", note: "", ...stamp(editedAt, by) },
		{ id: "block-fake-crawlers", name: "Block clients pretending to be search crawlers", enabled: true, threat: { kind: "bot", botClass: "fake_crawler" }, source: any, target: target(), action: { type: "block" }, enforcedAt: "edge", note: "", ...stamp(editedAt, by) },
		{ id: "login-rate-limit", name: "Slow down sign-in bursts", enabled: true, threat: { kind: "rate", requestsPerSecond: 5, burst: 20 }, source: any, target: target(["support-assistant"], ["/login"]), action: { type: "block" }, enforcedAt: "edge", note: "", ...stamp(editedAt, by) },
		{ id: "monitor-prompt-injection", name: "Count prompt injection on storefront chat", enabled: true, threat: { kind: "attack", category: "prompt_injection" }, source: any, target: target(["support-assistant"], ["/chat"]), action: { type: "monitor" }, enforcedAt: "edge", note: "Monitor first; block once a week shows no false positives.", ...stamp(editedAt, by) },
		{ id: "block-scanner-network", name: "Block the scanner network on contracts", enabled: false, threat: { kind: "any_attack" }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, target: target(["contract-reviewer"]), action: { type: "block" }, enforcedAt: "auto", note: "Off while contract-reviewer stays in monitor mode.", ...stamp(editedAt, by) },
	];
	const groups = { packs: {}, crawlerVerify: true };
	const appRoutes = {};
	for (const r of EDGE_ROUTES) (appRoutes[r.app] ||= []).push(r.route);
	const v1 = { rules: imported, groups: { packs: {}, crawlerVerify: null } };
	// People's rules go first where order matters: the exception above the blocks.
	const v2 = { rules: [written[0], ...imported, ...written.slice(1)], groups };
	const version = (n, set, change, source, comment, userId, ago) => ({
		id: `demo_ruleset_v${n}`,
		databaseConfigId: ids.databaseConfigId,
		version: n,
		rules: set,
		appRoutes,
		hash: ruleSetHash(set),
		change,
		source,
		comment,
		changedByUserId: userId,
		createdAt: new Date(now - ago),
	});
	return [
		// As messages/en.ts SR_IMPORTED_COMMENT words it.
		version(1, v1, "imported", "import", `Imported ${imported.length} custom rules`, null, 21 * DAY),
		version(2, v2, "updated", "direct", "Storefront hardening before the holiday sale", by, 6 * DAY),
	];
}

/**
 * Hits for the rules in the last day: the Edge findings the written rules
 * count (crawlers that are not, sign-in bursts, prompt injection on chat, a
 * browser check) on top of runtime-security.js's background, and the imported
 * RASP rule's own reports (custom.<id>). Its own random stream, so the rest
 * of the demo's telemetry is unchanged.
 */
const RULE_FINDINGS = [
	{ rule: "bot.fake", decision: "blocked", weight: 4 },
	{ rule: "challenge.issued", decision: "challenged", weight: 3 },
	{ rule: "challenge.passed", decision: "allowed", weight: 2 },
	{ rule: "ratelimit.exceeded", decision: "blocked", rateLimit: "login-rate-limit", path: "/login", route: "storefront-chat", weight: 3 },
	{ rule: "ai_app.injection", decision: "monitored", path: "/chat", route: "storefront-chat", weight: 3 },
];
const RULE_FINDINGS_PER_DAY = 30;

function securityOpsTelemetry(world, { now, days, tenant }) {
	const rng = createRng("northwind:security-ops");
	const spans = [];
	const from = now - Math.min(days, 7) * DAY;
	const count = Math.round(((now - from) / DAY) * RULE_FINDINGS_PER_DAY);
	for (let i = 0; i < count; i++) {
		const finding = rng.weighted(RULE_FINDINGS.map((f) => [f, f.weight]));
		const span = edgeSpan(rng, rng.int(from, now - MINUTE), finding);
		const event = span["Events.Attributes"][0];
		if (finding.rule === "ai_app.injection") {
			event["shield360.edge.ai_app.categories"] = "instruction_override";
			event["shield360.edge.ai_app.score"] = "0.91";
		}
		if (finding.rule.startsWith("challenge.")) event["shield360.edge.challenge.reason"] = "rule:block-fake-crawlers";
		spans.push(span);
	}
	// The imported custom rule's reports: a few a day from one scraper.
	const custom = [];
	for (let h = 2; h < 24 * Math.min(days, 7); h += 5) {
		custom.push(
			attackRow(world, tenant, ["internal-search", "custom_rule", `custom.${IMPORTED_RASP_RULE.id}`, "blocked", "http.request", "/api/export", "GET", 0, rng.int(2, 9)], now - h * HOUR - rng.int(0, 40) * MINUTE, rng.hex(24))
		);
	}
	return { spans, raspEvents: custom, gauge: cloudMetricRows(now - DAY, now) };
}

// ------------------------------------------------------- cloud metrics (AWS)

/** AWS's documentation account: never a real one (tools/oss allows exactly this id). */
const AWS_ACCOUNT = "123456789012";
const AWS_REGION = "us-east-2";
const CLOUD_RESOURCES = [
	{ service: "ec2", primary: "i-0a1b2c3d4e5f60001", name: "batch-runner-01", platform: "aws_ec2", metrics: [["aws.ec2.cpu_utilization", "%", [18, 46], 0.01], ["aws.ec2.network_in", "By", [2.1e7, 6.4e7]], ["aws.ec2.network_out", "By", [8e6, 2.6e7]]] },
	{ service: "rds", primary: "orders-db", name: "orders-db", platform: "aws_rds", metrics: [["aws.rds.cpu_utilization", "%", [22, 61]], ["aws.rds.database_connections", "1", [38, 92]], ["aws.rds.read_latency", "s", [0.0012, 0.0041]]] },
	{ service: "lambda", primary: "invoice-ocr-webhook", name: "invoice-ocr-webhook", platform: "aws_lambda", metrics: [["aws.lambda.invocations", "1", [40, 180]], ["aws.lambda.errors", "1", [0, 3]], ["aws.lambda.duration", "ms", [320, 910]]] },
];

/** As lib/platform/cloud-metrics/entities.ts awsResource + resourceAttributes + pointLabels. */
function cloudResource(r) {
	const arn = { ec2: `arn:aws:ec2:${AWS_REGION}:${AWS_ACCOUNT}:instance/${r.primary}`, rds: `arn:aws:rds:${AWS_REGION}:${AWS_ACCOUNT}:db:${r.primary}`, lambda: `arn:aws:lambda:${AWS_REGION}:${AWS_ACCOUNT}:function:${r.primary}` }[r.service];
	const extra = r.service === "ec2" ? { "host.id": r.primary, "host.name": r.name } : r.service === "lambda" ? { "faas.name": r.primary } : {};
	const resource = {
		"service.name": "aws-cloudwatch",
		"shield360.source": "cloud-metrics",
		"shield360.cloud.service": r.service,
		"shield360.cloud.resource_name": r.name,
		"cloud.provider": "aws",
		"cloud.platform": r.platform,
		"cloud.account.id": AWS_ACCOUNT,
		"cloud.resource_id": arn,
		"cloud.region": AWS_REGION,
		...extra,
	};
	const labels = { cloud: "aws", cloud_service: r.service, resource: r.name, resource_id: arn, region: AWS_REGION, account: AWS_ACCOUNT };
	return { resource, labels };
}

/** A value in [0, 1) fixed by its series and time, so the seed and the trickle write the same point. */
const noise = (key) => parseInt(sha(key).slice(0, 8), 16) / 0x100000000;
const CLOUD_STEP = 5 * MINUTE;

/**
 * The points of every resource at each 5-minute mark in [from, to), written
 * as the cloud pull writes them (otlp.ts): the seed writes the last day, the
 * trickle (live.js) each slice after it.
 */
function cloudMetricRows(from, to) {
	const rows = [];
	for (const r of CLOUD_RESOURCES) {
		const { resource, labels } = cloudResource(r);
		for (let ts = Math.ceil(from / CLOUD_STEP) * CLOUD_STEP; ts < to; ts += CLOUD_STEP) {
			const hour = new Date(ts).getUTCHours();
			const busy = hour >= 13 && hour <= 23 ? 1 : 0.45;
			for (const [name, unit, [lo, hi], hostCpu] of r.metrics) {
				const value = Math.round((lo + (hi - lo) * busy * (0.75 + 0.25 * noise(`${r.primary}:${name}:${ts}`))) * 10000) / 10000;
				const row = (metric, metricUnit, v) => ({ ResourceAttributes: resource, ServiceName: "aws-cloudwatch", ScopeName: "shield360.cloud-metrics", MetricName: metric, MetricUnit: metricUnit, Attributes: labels, StartTimeUnix: iso(ts), TimeUnix: iso(ts), Value: v });
				rows.push(row(name, unit, value));
				if (hostCpu) rows.push(row("system.cpu.utilization", "1", Math.round(value * hostCpu * 10000) / 10000));
			}
		}
	}
	return rows;
}

function buildCloudConnection(world, ids, now) {
	return {
		id: "cloud-metrics:demo-aws",
		category: "cloud-metrics",
		type: "aws_cloudwatch",
		name: "Northwind production (AWS)",
		environment: world.company.environment,
		organisationId: ids.organisationId,
		projectId: ids.projectId,
		settings: JSON.stringify({
			roleArn: `arn:aws:iam::${AWS_ACCOUNT}:role/Shield360CloudMetrics`,
			externalId: `s360-demo-${sha(ids.projectId).slice(0, 16)}`,
			regions: [AWS_REGION],
			services: CLOUD_RESOURCES.map((r) => r.service),
			syncMinutes: "15",
		}),
		secretRef: null,
		// Paused: the scheduler never pulls it; the seed writes its series.
		status: "disabled",
		metadata: JSON.stringify({ category: "cloud-metrics", lastSync: { at: iso(now), ok: true, message: `Read ${CLOUD_RESOURCES.length} resources in ${AWS_REGION}.` } }),
		createdAt: new Date(now - 30 * DAY),
	};
}

// --------------------------------------------------------------- Bot Check

function buildBotCheck(ids, now) {
	const rng = createRng("northwind:bot-check");
	const site = {
		id: "demo_botcheck_storefront",
		databaseConfigId: ids.databaseConfigId,
		name: "Storefront sign-up",
		// As lib/platform/bot-check/keys.ts newPublicKey; the secret is never kept.
		publicKey: `s360ck_pub_${randomBytes(24).toString("base64url")}`,
		secretHash: sha(randomBytes(32).toString("base64url")),
		secretHint: "demo",
		hostnames: ["shop.northwind-demo.example"],
		mode: "enforce",
		createdByUserId: ids.userId,
		createdAt: new Date(now - 40 * DAY),
	};
	const VERDICTS = [
		[{ verdict: "human", success: true, signals: [] }, 70],
		[{ verdict: "likely_bot", success: false, signals: ["headless", "no_interaction"] }, 14],
		[{ verdict: "verified_agent", success: true, signals: ["agent_passport"], agent: "northwind-buyer-agent" }, 6],
		[{ verdict: "unknown", success: false, signals: ["expired"], errorCodes: ["timeout-or-duplicate"] }, 4],
	];
	const events = [];
	const counts = [];
	for (let h = 0; h < 7 * 24; h++) {
		const hour = Math.floor((now - h * HOUR) / HOUR) * HOUR;
		const n = rng.int(2, 7);
		counts.push({ siteId: site.id, databaseConfigId: ids.databaseConfigId, hour: new Date(hour), issued: n + rng.int(0, 3) });
		for (let i = 0; i < n; i++) {
			const v = rng.weighted(VERDICTS);
			events.push({
				id: `demo_botcheck_event_${events.length + 1}`,
				databaseConfigId: ids.databaseConfigId,
				siteId: site.id,
				tokenHash: null,
				passportId: v.agent ? `demo-passport-${events.length + 1}` : null,
				success: v.success,
				verdict: v.verdict,
				errorCodes: v.errorCodes || [],
				signals: v.signals,
				hostname: "shop.northwind-demo.example",
				agent: v.agent || null,
				visitorHash: rng.hex(32),
				createdAt: new Date(hour + rng.int(0, HOUR - 1)),
			});
		}
	}
	return { sites: [site], events, counts };
}

// --------------------------------------------------------------- playbooks

function buildPlaybooks(ids, now, people) {
	const env = { organisationId: ids.organisationId, projectId: ids.projectId, databaseConfigId: ids.databaseConfigId };
	const base = { minSeverity: "info", kinds: [], responseTriggers: [], minConfidence: 0, entityTypes: [], threshold: 70 };
	const playbook = (id, fields) => ({
		id,
		...env,
		enabled: true,
		dryRun: true,
		maxRunsPerHour: 10,
		containmentsPerHour: 1,
		createdByUserId: people.security.id,
		updatedByUserId: people.security.id,
		createdAt: new Date(now - 12 * DAY),
		...fields,
	});
	// The templates (lib/security/playbooks/shared.ts playbookTemplates), named as messages/en.ts names them.
	const playbooks = [
		playbook("demo_playbook_investigate", {
			name: "Enrich and investigate high detections",
			description: "Look up where it came from and whether threat intel knows it, then ask the investigator for a summary.",
			templateKey: "enrich_investigate_high",
			trigger: { ...base, type: "detection", minSeverity: "warning" },
			steps: [
				{ id: "s1", type: "enrich_geo" },
				{ id: "s2", type: "enrich_intel" },
				{ id: "s3", type: "investigate" },
			],
			lastRunAt: new Date(now - 5 * HOUR),
		}),
		playbook("demo_playbook_escalate", {
			name: "Escalate critical detections",
			description: "Tell the security on-call and open a case.",
			templateKey: "escalate_critical",
			trigger: { ...base, type: "detection", minSeverity: "critical" },
			steps: [
				{ id: "s1", type: "notify", channelId: "demo_channel_security" },
				{ id: "s3", type: "case", caseAction: "open", caseSeverity: "critical" },
			],
			maxRunsPerHour: 20,
		}),
		// Could contain, so it stays off in the demo (and would ask for an approval first).
		playbook("demo_playbook_bruteforce", {
			name: "Block brute-force sign-in",
			description: "Enrich, ask for approval, block the network for an hour and open a case.",
			templateKey: "block_bruteforce",
			enabled: false,
			trigger: { ...base, type: "response_rule", responseTriggers: ["auth_failures"] },
			steps: [
				{ id: "s1", type: "enrich_geo" },
				{ id: "s2", type: "enrich_intel" },
				{ id: "s3", type: "approval", note: "Block this network for an hour?" },
				{ id: "s4", type: "contain_block", ttlMinutes: 60 },
				{ id: "s5", type: "case", caseAction: "open", caseSeverity: "high" },
			],
			containmentsPerHour: 5,
		}),
	];
	const started = now - 5 * HOUR;
	const step = (s, i, fields) => ({ ...s, status: "dry_run", startedAt: iso(started + i * 1500), finishedAt: iso(started + i * 1500 + 900), durationMs: 900, ...fields });
	const runs = [
		{
			id: "demo_playbook_run_1",
			playbookId: "demo_playbook_investigate",
			...env,
			triggerKey: "alert:demo_alert_rasp_3",
			triggerType: "detection",
			subject: { type: "alert", id: "demo_alert_rasp_3", kind: "rasp.attack", title: "Path traversal seen (monitor mode) in contract-reviewer", severity: "critical", link: "/alerts?status=all#demo_alert_rasp_3" },
			status: "succeeded",
			dryRun: true,
			steps: [
				step(playbooks[0].steps[0], 0, { detail: "Would look up 203.0.113.0/24: documentation network, no country." }),
				step(playbooks[0].steps[1], 1, { detail: "Would check threat intel: 1 manual indicator matches." }),
				step(playbooks[0].steps[2], 2, { detail: "Would ask the investigator for a summary of the case." }),
			],
			stepIndex: 3,
			context: { intel: { matched: true, confidence: 80, sources: ["manual"], indicators: 1 } },
			createdAt: new Date(started),
			finishedAt: new Date(started + 4 * 1500),
		},
	];
	return { playbooks, runs };
}

// ------------------------------------------------------------ threat intel

function buildThreatIntel(ids, now, people) {
	const cfg = ids.databaseConfigId;
	const indicator = (n, type, value, confidence, description) => ({
		id: `demo_ioc_${n}`,
		databaseConfigId: cfg,
		feedId: null,
		sourceKey: "manual",
		type,
		value,
		confidence,
		source: "manual",
		description,
		firstSeenAt: new Date(now - 18 * DAY),
		lastSeenAt: new Date(now - 18 * DAY),
		expiresAt: new Date(now + 12 * DAY),
		createdByUserId: people.security.id,
	});
	const indicators = [
		indicator(1, "ip", "203.0.113.14", 80, "Scanner seen probing three retailers this month (shared by an ISAC partner)."),
		indicator(2, "cidr", "198.51.100.0/24", 60, "Hosting range behind fake crawler traffic."),
		indicator(3, "domain", "paste.northwind-demo.example", 70, "Paste site used to move data out of sandboxes."),
		indicator(4, "sha256", sha("northwind-demo:dropper"), 90, "Dropper hash from a phishing campaign; never seen here."),
	];
	const match = (n, ioc, field, count, firstAgo, lastAgo) => ({
		id: `demo_ioc_match_${n}`,
		databaseConfigId: cfg,
		indicatorId: ioc.id,
		type: ioc.type,
		value: ioc.value,
		field,
		confidence: ioc.confidence,
		source: ioc.source,
		count,
		firstAt: new Date(now - firstAgo),
		lastAt: new Date(now - lastAgo),
		alertedAt: new Date(now - firstAgo + MINUTE),
		createdAt: new Date(now - firstAgo),
	});
	const matches = [match(1, indicators[0], "edge_client", 41, 6 * DAY, 2 * HOUR), match(2, indicators[1], "edge_network", 63, 5 * DAY, 40 * MINUTE)];
	return { indicators, matches };
}

// -------------------------------------------------------------------- risk

function buildRisks(ids, now) {
	const at = (ago) => iso(now - ago);
	const risk = (n, entityType, entityKey, label, score, factors) => ({
		id: `demo_risk_${n}`,
		databaseConfigId: ids.databaseConfigId,
		entityType,
		entityKey,
		label,
		score,
		factors,
		computedAt: new Date(now - 10 * MINUTE),
		peakScore: score,
	});
	return [
		risk(1, "client_network", "203.0.113.0/24", "203.0.113.0/24", 86, [
			{ category: "detection", points: 44, signals: 31, latestAt: at(2 * HOUR) },
			{ category: "ioc_match", points: 26, signals: 1, latestAt: at(2 * HOUR) },
			{ category: "containment", points: 16, signals: 2, latestAt: at(DAY) },
		]),
		risk(2, "client_network", "198.51.100.0/24", "198.51.100.0/24", 58, [
			{ category: "detection", points: 34, signals: 22, latestAt: at(HOUR) },
			{ category: "ioc_match", points: 24, signals: 1, latestAt: at(40 * MINUTE) },
		]),
		risk(3, "app", "contract-reviewer", "contract-reviewer", 64, [
			{ category: "detection", points: 38, signals: 5, latestAt: at(4 * HOUR) },
			{ category: "case", points: 26, signals: 1, latestAt: at(DAY) },
		]),
		risk(4, "agent", "demo_agent_triage", "support-triage-bot", 22, [{ category: "policy_violation", points: 22, signals: 2, latestAt: at(3 * DAY) }]),
		risk(5, "client_network", "192.0.2.0/24", "192.0.2.0/24", 18, [{ category: "detection", points: 18, signals: 4, latestAt: at(2 * DAY) }]),
	];
}

// ---------------------------------------------------------------- problems

/** One open problem behind the acknowledged incident (platform-records.js demo_incident_2), and the closed one behind the chat outage. */
function buildProblems(ids, now) {
	const env = { organisationId: ids.organisationId, projectId: ids.projectId, databaseConfigId: ids.databaseConfigId };
	const openStart = now - 2 * HOUR - 6 * MINUTE;
	const root = "service:invoice-extractor";
	const ext = "external:generativelanguage.googleapis.com";
	const open = {
		id: "demo_problem_invoice",
		...env,
		status: "open",
		openKey: root,
		title: "invoice-extractor: uploads failing since the last release",
		severity: "critical",
		rootNode: root,
		rootLabel: "invoice-extractor",
		rootCause: {
			node: root,
			label: "invoice-extractor",
			kind: "service",
			rule: "deepest_first",
			startedAt: openStart,
			metrics: { requests: 1840, errorRate: 0.31, p95: 2900 },
			signalTypes: ["uptime", "error_jump", "alert"],
			alternatives: [{ node: ext, label: "generativelanguage.googleapis.com", startedAt: openStart + 9 * MINUTE, reason: "started_later" }],
			topErrors: [{ operation: "POST /v1/invoices/extract", type: "ValidationError", message: null, count: 412, traceId: sha("demo-problem-trace-1").slice(0, 32), spanId: sha("demo-problem-span-1").slice(0, 16) }],
			change: { kind: "deploy", label: "invoice-extractor release rolled out", at: iso(openStart - 14 * MINUTE), minutesBefore: 14, sameEntity: true },
			agentKey: "invoice-extractor",
		},
		blastRadius: { nodes: [{ node: "service:batch-runner", label: "batch-runner", kind: "service", affected: true, requests: 220, errorRate: 0.28, depth: 1 }], requests: 220, failedRequests: 62 },
		signals: [
			{ type: "uptime", sourceId: "demo_monitor_6", node: root, severity: "critical", title: "Invoice upload API", startedAt: openStart, lastAt: now - 4 * MINUTE },
			{ type: "error_jump", sourceId: "invoice-extractor", node: root, severity: "warning", title: "Error rate 31% (from 2%)", startedAt: openStart + 2 * MINUTE, lastAt: now - 6 * MINUTE, value: 0.31 },
			{ type: "alert", sourceId: "demo_alert_incident_1", node: root, severity: "critical", title: "Invoice upload API is down", startedAt: openStart + 6 * MINUTE, lastAt: now - 10 * MINUTE, link: "/alerts?status=all#demo_alert_incident_1" },
		],
		signalCount: 3,
		graph: {
			nodes: [
				{ id: "service:batch-runner", label: "batch-runner", kind: "service", affected: true, root: false },
				{ id: root, label: "invoice-extractor", kind: "service", affected: true, root: true },
				{ id: ext, label: "generativelanguage.googleapis.com", kind: "external", affected: false, root: false },
			],
			edges: [
				{ source: "service:batch-runner", target: root, requests: 220, errorRate: 0.28 },
				{ source: root, target: ext, requests: 1270, errorRate: 0.01 },
			],
		},
		incidentId: "demo_incident_2",
		startedAt: new Date(openStart),
		lastSignalAt: new Date(now - 4 * MINUTE),
		acknowledgedAt: new Date(now - 100 * MINUTE),
		acknowledgedByUserId: null,
		createdAt: new Date(openStart),
	};
	const closedStart = now - 3 * DAY - 2 * MINUTE;
	const chat = "service:support-assistant";
	const closed = {
		id: "demo_problem_chat",
		...env,
		status: "closed",
		openKey: null,
		title: "support-assistant: storefront chat down",
		severity: "critical",
		rootNode: chat,
		rootLabel: "support-assistant",
		rootCause: {
			node: chat,
			label: "support-assistant",
			kind: "service",
			rule: "only_node",
			startedAt: closedStart,
			metrics: { requests: 960, errorRate: 0.64, p95: 30000 },
			signalTypes: ["uptime", "alert"],
			alternatives: [],
			topErrors: [{ operation: "POST /v1/tickets/{id}/reply", type: "UpstreamTimeout", message: null, count: 590, traceId: sha("demo-problem-trace-2").slice(0, 32), spanId: sha("demo-problem-span-2").slice(0, 16) }],
			change: { kind: "deploy", label: "support-assistant release rolled out", at: iso(closedStart - 22 * MINUTE), minutesBefore: 22, sameEntity: true },
			agentKey: "support-assistant",
		},
		blastRadius: { nodes: [], requests: 0, failedRequests: 0 },
		signals: [
			{ type: "uptime", sourceId: "demo_monitor_1", node: chat, severity: "critical", title: "Storefront chat", startedAt: closedStart, lastAt: closedStart + 55 * MINUTE },
			{ type: "alert", sourceId: "demo_alert_incident_2", node: chat, severity: "critical", title: "Storefront chat is down", startedAt: closedStart + 3 * MINUTE, lastAt: closedStart + 50 * MINUTE, link: "/alerts?status=all#demo_alert_incident_2" },
		],
		signalCount: 2,
		graph: { nodes: [{ id: chat, label: "support-assistant", kind: "service", affected: true, root: true }], edges: [] },
		incidentId: "demo_incident_3",
		startedAt: new Date(closedStart),
		lastSignalAt: new Date(closedStart + 55 * MINUTE),
		closedAt: new Date(closedStart + 70 * MINUTE),
		createdAt: new Date(closedStart),
	};
	return [open, closed];
}

// ------------------------------------------------------- funnels and usage

function buildFunnels(ids, now, people) {
	return [
		{
			id: "demo_funnel_support_reply",
			organisationId: ids.organisationId,
			projectId: ids.projectId,
			databaseConfigId: ids.databaseConfigId,
			name: "Support reply: request to model answer",
			// lib/platform/traces/funnel.ts parseFunnelDefinition; the spans infra.js writes.
			definition: {
				steps: [
					{ name: "Reply requested", service: "support-assistant", operation: "POST /v1/tickets/{id}/reply", attributes: [], status: "any" },
					{ name: "Handbook searched", service: "internal-search", operation: "GET /v1/search", attributes: [], status: "any" },
					{ name: "Model answered", service: "support-assistant", operation: "POST api.openai.com", attributes: [], status: "ok" },
				],
				range: "24h",
			},
			shared: true,
			createdByUserId: people.engineer.id,
			createdAt: new Date(now - 9 * DAY),
		},
	];
}

/** The usage meter for the last 30 days and one cap: debug logs of internal-search, capped once a noisy release shipped. */
function buildIngest(ids, now, people) {
	const rng = createRng("northwind:ingest-usage");
	const env = { organisationId: ids.organisationId, projectId: ids.projectId, databaseConfigId: ids.databaseConfigId };
	const caps = [
		{
			id: "demo_ingest_cap_search_logs",
			...env,
			signal: "logs",
			service: "internal-search",
			dailyLimit: BigInt(2_000_000),
			keepPercent: 100,
			overflowKeepPercent: 10,
			keepErrors: true,
			enabled: true,
			createdByUserId: people.engineer.id,
			updatedByUserId: people.engineer.id,
			createdAt: new Date(now - 11 * DAY),
		},
	];
	const SERVICES = [
		["support-assistant", { spans: 410_000, logs: 620_000, metrics: 1_900_000 }],
		["contract-reviewer", { spans: 120_000, logs: 240_000, metrics: 900_000 }],
		["internal-search", { spans: 380_000, logs: 2_600_000, metrics: 1_100_000 }],
		["invoice-extractor", { spans: 90_000, logs: 150_000, metrics: 700_000 }],
		["shield360-edge", { spans: 1_400_000, logs: 0, metrics: 400_000 }],
	];
	const days = [];
	const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
	for (let d = 29; d >= 0; d--) {
		const day = today - d * DAY;
		const weekend = [0, 6].includes(new Date(day).getUTCDay()) ? 0.55 : 1;
		const share = d === 0 ? (now - today) / DAY : 1;
		for (const [service, volume] of SERVICES) {
			for (const signal of ["spans", "logs", "metrics"]) {
				const received = Math.round(volume[signal] * weekend * share * (0.85 + 0.3 * rng.next()));
				if (!received) continue;
				const capped = signal === "logs" && service === "internal-search" && d <= 11 ? Math.max(0, Math.round((received - 2_000_000 * share) * 0.9)) : 0;
				const kept = received - capped;
				days.push({
					databaseConfigId: ids.databaseConfigId,
					day: new Date(day),
					signal,
					service,
					received: BigInt(received),
					kept: BigInt(kept),
					capped: BigInt(capped),
					sampled: BigInt(0),
					labelsDropped: BigInt(0),
					bytes: BigInt(signal === "logs" ? kept * 420 : 0),
				});
			}
		}
	}
	return { caps, days };
}

// ------------------------------------------------------ attack story case

const caseRecordId = (ids, key) => `c${sha(`${ids.databaseConfigId}:${key}`).slice(0, 24)}`;
const STORY_STAGE_OF = {
	"deception.hit": "recon",
	"openapi.violation": "recon",
	"bot.fake": "recon",
	"challenge.issued": "recon",
	"waf.matched": "exploit",
	"waf.blocked": "exploit",
	"ai_app.injection": "exploit",
	"ratelimit.exceeded": "outcome",
	"access.denied": "outcome",
	"access.feed": "outcome",
	"reputation.escalated": "outcome",
};
const STORY_STEPS = {
	entry: { title: "First requests from the scanner network", narrative: "The network started sending requests to the storefront through Edge.", tactic: { id: "TA0043", name: "Reconnaissance" }, technique: { id: "T1595", name: "Active Scanning" } },
	recon: { title: "Probing for decoys and undocumented parameters", narrative: "Requests touched decoy paths and parameters the API does not declare: mapping what the app exposes.", tactic: { id: "TA0043", name: "Reconnaissance" }, technique: { id: "T1595.002", name: "Vulnerability Scanning" } },
	exploit: { title: "Injection attempts stopped by the WAF", narrative: "Requests carried SQL injection, cross-site scripting and file-path payloads; Edge's WAF matched them.", tactic: { id: "TA0001", name: "Initial Access" }, technique: { id: "T1190", name: "Exploit Public-Facing Application" } },
	outcome: { title: "Network refused at Edge", narrative: "Edge rate-limited the network, then refused it from the deny list and its reputation score. Nothing reached the app.", tactic: { id: "TA0040", name: "Impact" }, technique: { id: "T1499", name: "Endpoint Denial of Service" } },
};

/**
 * A security case about the scanner network (203.0.113.0/24) and its attack
 * story, built from the night's own Edge spans the way the worker builds one
 * from the records (narratedBy "records"): every step points at real spans.
 */
function buildAttackCase(ids, now, people, telemetry, env) {
	const network = "203.0.113.0/24";
	const spans = ((telemetry && telemetry.otel_traces) || [])
		.filter((s) => s["Events.Name"]?.[0] === "shield360.edge.event" && s["Events.Attributes"][0]["shield360.edge.client.network"] === network && Date.parse(s.Timestamp) <= now)
		.sort((a, b) => Date.parse(a.Timestamp) - Date.parse(b.Timestamp));
	if (!spans.length) return null;
	const windowHours = 12;
	const end = Date.parse(spans[spans.length - 1].Timestamp);
	const start = end - windowHours * HOUR;
	const inWindow = spans.filter((s) => Date.parse(s.Timestamp) >= start);
	const evidenceOf = (s) => {
		const e = s["Events.Attributes"][0];
		return { ref: `request:${s.TraceId}:${s.SpanId}`, kind: "request", at: s.Timestamp, label: `${s.SpanAttributes["http.request.method"]} ${e["shield360.edge.path"]} → ${s.SpanAttributes["http.response.status_code"]} (${e["shield360.edge.rule"]})` };
	};
	const byStage = { entry: inWindow.slice(0, 1) };
	for (const s of inWindow) {
		const stage = STORY_STAGE_OF[s["Events.Attributes"][0]["shield360.edge.rule"]];
		if (stage) (byStage[stage] ||= []).push(s);
	}
	const steps = [];
	for (const stage of ["entry", "recon", "exploit", "outcome"]) {
		const list = (byStage[stage] || []).slice(0, 12);
		if (!list.length) continue;
		const meta = STORY_STEPS[stage];
		steps.push({
			id: `s${steps.length + 1}`,
			stage,
			title: meta.title,
			narrative: meta.narrative,
			at: list[0].Timestamp,
			evidence: list.map(evidenceOf),
			tactic: meta.tactic,
			technique: meta.technique,
			confidence: stage === "entry" ? "medium" : "high",
			cost: { aiUsd: 0, aiTokens: 0, computeUsd: null, serverMs: list.reduce((n, s) => n + Number(s.SpanAttributes["shield360.edge.upstream_ms"] || 0), 0) },
		});
	}
	const apps = Array.from(new Set(inWindow.map((s) => s.SpanAttributes["shield360.rasp.app"])));
	const totals = { aiUsd: 0, aiTokens: 0, computeUsd: null, serverMs: steps.reduce((n, st) => n + st.cost.serverMs, 0) };
	const story = {
		version: 1,
		builtAt: iso(now - 30 * MINUTE),
		window: { start: iso(start), end: iso(end) },
		client: { network, kind: "scanner", country: "", byAddress: true, isSubject: false },
		summary: `A scanner on ${network} probed ${apps.join(", ")} through Edge for ${windowHours} hours: decoys and undeclared parameters first, then injection payloads the WAF stopped, until Edge refused the network. No request reached the apps' data.`,
		narratedBy: "records",
		steps,
		path: {
			nodes: [{ id: "client", kind: "client", label: network }, { id: "edge", kind: "edge", label: "Shield360 Edge" }, ...apps.map((a) => ({ id: `service:${a}`, kind: "service", label: a }))],
			edges: [{ from: "client", to: "edge", count: inWindow.length }, ...apps.map((a) => ({ from: "edge", to: `service:${a}`, count: inWindow.filter((s) => s.SpanAttributes["shield360.rasp.app"] === a && s.SpanAttributes["shield360.edge.answered"] !== "true").length }))],
		},
		totals,
		dropped: 0,
		truncated: false,
	};
	const id = caseRecordId(ids, "case:attack-story");
	const createdAt = new Date(end + 10 * MINUTE);
	const securityCase = {
		id,
		databaseConfigId: ids.databaseConfigId,
		title: `Scanner network ${network} probing the storefront`,
		description: "Opened from the Edge detections: decoy hits, WAF blocks and a deny-list refusal from one network.",
		severity: "high",
		status: "investigating",
		resolution: "",
		source: "manual",
		assigneeUserId: people.security.id,
		slaDueAt: new Date(createdAt.getTime() + 72 * HOUR),
		riskScore: 86,
		createdByUserId: people.security.id,
		updatedByUserId: people.security.id,
		createdAt,
		updatedAt: new Date(createdAt.getTime() + 30 * MINUTE),
	};
	const events = [
		{ id: caseRecordId(ids, "case:attack-story:step:1"), caseId: id, databaseConfigId: ids.databaseConfigId, action: "create", fromStatus: null, toStatus: "new", changed: [], body: "", actorUserId: people.security.id, createdAt },
		{ id: caseRecordId(ids, "case:attack-story:step:2"), caseId: id, databaseConfigId: ids.databaseConfigId, action: "start", fromStatus: "new", toStatus: "investigating", changed: [], body: "", actorUserId: people.security.id, createdAt: new Date(createdAt.getTime() + 20 * MINUTE) },
	];
	const attackStory = {
		id: caseRecordId(ids, "case:attack-story:story"),
		organisationId: ids.organisationId,
		databaseConfigId: ids.databaseConfigId,
		caseId: id,
		status: "done",
		trigger: "manual",
		windowHours,
		requestedByUserId: people.security.id,
		attempts: 1,
		story,
		// The client the story follows, sealed as the worker seals it (a documentation address); null without the app's key.
		targetSealed: sealedTarget(env, inWindow),
		queuedAt: new Date(now - 32 * MINUTE),
		startedAt: new Date(now - 31 * MINUTE),
		finishedAt: new Date(now - 30 * MINUTE),
	};
	return { cases: [securityCase], events, stories: [attackStory] };
}

/** The story's client, sealed as the app seals it, or null without a key (never stored in the clear). */
function sealedTarget(env, spans) {
	const ip = spans.map((s) => s["Events.Attributes"][0]["shield360.edge.client.ip"]).find(Boolean);
	if (!ip || !env) return null;
	const sealed = sealSecret(ip, env);
	return sealed && sealed !== ip ? sealed : null;
}

// -------------------------------------------------------- query dashboard

/** An Engineering query dashboard with every newer panel type, over sources the demo fills (lib/query/sources.ts). */
function buildQueryDashboard(ids, now, people) {
	const options = (o = {}) => ({ unit: "none", reduce: "last", decimals: null, min: null, max: null, legend: "", stacked: false, thresholds: [], mappings: [], legendPlacement: "bottom", buckets: null, limit: null, ...o });
	const q = (expr, hidden = false) => ({ name: "A", type: "promql", expr, ...(hidden ? { hidden } : {}) });
	const panel = (id, title, viz, query, opts, grid) => ({ id, title, description: "", type: "query", viz, query: { queries: [query], formulas: [] }, options: options(opts), timeOverride: null, grid });
	const definition = {
		version: 1,
		time: "6h",
		variables: [],
		panels: [
			panel("req-stat", "Requests per second", "stat", q('sum(rate(spans_total{kind="server"}[5m]))'), { unit: "reqps", reduce: "avg", decimals: 1 }, { x: 0, y: 0, w: 3, h: 6 }),
			panel("err-stat", "Error spans, last hour", "stat", q('sum(increase(spans_total{kind="server",status="error"}[1h]))'), { unit: "count", thresholds: [{ value: 10, color: "warning" }, { value: 50, color: "error" }] }, { x: 3, y: 0, w: 3, h: 6 }),
			panel("busiest", "Busiest services", "toplist", q('sum by (service) (rate(spans_total{kind="server"}[5m]))'), { unit: "reqps", legend: "{{service}}", reduce: "avg", limit: 10 }, { x: 6, y: 0, w: 6, h: 6 }),
			panel("errors-by-service", "Errors by service", "bargauge", q('sum by (service) (increase(spans_total{kind="server",status="error"}[1h]))'), { unit: "count", legend: "{{service}}", reduce: "sum", limit: 8, thresholds: [{ value: 5, color: "warning" }, { value: 20, color: "error" }] }, { x: 0, y: 6, w: 6, h: 9 }),
			panel("latency-histogram", "Server latency distribution", "histogram", q('sum by (le) (increase(span_duration_seconds_bucket{kind="server"}[1h]))'), { unit: "seconds" }, { x: 6, y: 6, w: 6, h: 9 }),
			panel("health", "Service health", "state", q('sum by (service) (increase(spans_total{kind="server",status="error"}[5m]))'), {
				legend: "{{service}}",
				mappings: [
					{ type: "range", from: null, to: 0, text: "Healthy", color: "success" },
					{ type: "range", from: 0.001, to: 5, text: "Some errors", color: "warning" },
					{ type: "range", from: 5, to: null, text: "Failing", color: "error" },
				],
			}, { x: 0, y: 15, w: 12, h: 8 }),
			panel("logs-table", "Log volume by service and severity", "table", q('sum by (service, severity) (increase(log_records_total[1h]))'), { unit: "count", reduce: "sum" }, { x: 0, y: 23, w: 12, h: 9 }),
		],
	};
	return [
		{
			id: "demo_query_dashboard_services",
			organisationId: ids.organisationId,
			projectId: ids.projectId,
			databaseConfigId: ids.databaseConfigId,
			workspace: "engineering",
			title: "Service overview",
			description: "Traffic, errors, latency and logs for every Northwind service.",
			definition,
			createdByUserId: people.engineer.id,
			updatedByUserId: people.engineer.id,
			createdAt: new Date(now - 8 * DAY),
		},
	];
}

// ------------------------------------------------------------------ entry

function buildSecurityOps(world, ids, now, { telemetry = null, env = process.env } = {}) {
	const colleagues = demoColleagues(world);
	const people = {
		security: colleagues.find((c) => c.person.department === "Engineering") || colleagues[0],
		engineer: colleagues.find((c) => c.person.department === "Engineering") || colleagues[0],
	};
	return {
		ruleSets: buildRuleSet(ids, now, people),
		cloudConnection: buildCloudConnection(world, ids, now),
		botCheck: buildBotCheck(ids, now),
		...buildPlaybooks(ids, now, people),
		threatIntel: buildThreatIntel(ids, now, people),
		risks: buildRisks(ids, now),
		problems: buildProblems(ids, now),
		funnels: buildFunnels(ids, now, people),
		ingest: buildIngest(ids, now, people),
		attackCase: buildAttackCase(ids, now, people, telemetry, env),
		dashboards: buildQueryDashboard(ids, now, people),
	};
}

/** What the reset clears for these records: children before the rows they point at. */
const SECURITY_OPS_TABLES = [
	{ model: "securityRuleSetVersion", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// Whatever an import or a visitor's session left in the old custom-rule store.
	{ model: "raspCustomRule", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// A site takes its events and counts.
	{ model: "botCheckSite", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// A playbook takes its runs.
	{ model: "securityPlaybook", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "threatIntelMatch", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "threatIntelIndicator", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "threatIntelFeed", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "securityEntityRisk", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "problem", where: (ids) => ({ organisationId: ids.organisationId }) },
	{ model: "traceFunnel", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "ingestCap", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "ingestUsageDay", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	{ model: "queryDashboard", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
	// The attack story goes with its case (securityCase is cleared with the other cases, postgres.js).
	{ model: "analystAttackStory", where: (ids) => ({ databaseConfigId: ids.databaseConfigId }) },
];
/** The cloud connection, cleared after the tables above (postgres.js lists it beside the spend connectors). */
const CLOUD_CONNECTION_TABLE = { model: "connectorInstance", where: (ids) => ({ organisationId: ids.organisationId, projectId: ids.projectId, category: "cloud-metrics" }) };

async function createSecurityOpsRecords(tx, createAll, s) {
	await createAll(tx, "securityRuleSetVersion", s.ruleSets);
	await createAll(tx, "connectorInstance", [s.cloudConnection]);
	await createAll(tx, "botCheckSite", s.botCheck.sites);
	await createAll(tx, "botCheckEvent", s.botCheck.events);
	await createAll(tx, "botCheckChallengeCount", s.botCheck.counts);
	await createAll(tx, "securityPlaybook", s.playbooks);
	await createAll(tx, "securityPlaybookRun", s.runs);
	await createAll(tx, "threatIntelIndicator", s.threatIntel.indicators);
	await createAll(tx, "threatIntelMatch", s.threatIntel.matches);
	await createAll(tx, "securityEntityRisk", s.risks);
	await createAll(tx, "problem", s.problems);
	await createAll(tx, "traceFunnel", s.funnels);
	await createAll(tx, "ingestCap", s.ingest.caps);
	await createAll(tx, "ingestUsageDay", s.ingest.days);
	await createAll(tx, "queryDashboard", s.dashboards);
	if (s.attackCase) {
		await createAll(tx, "securityCase", s.attackCase.cases);
		await createAll(tx, "securityCaseEvent", s.attackCase.events);
		await createAll(tx, "analystAttackStory", s.attackCase.stories);
	}
}

module.exports = { buildSecurityOps, createSecurityOpsRecords, securityOpsTelemetry, cloudMetricRows, SECURITY_OPS_TABLES, CLOUD_CONNECTION_TABLE, LEGACY_EDGE, IMPORTED_RASP_RULE, AWS_ACCOUNT, ruleSetHash, canonicalJson };
