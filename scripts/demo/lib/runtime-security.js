// SHIELD: the demo's runtime security telemetry, as the producers write it:
//
//   Shield360 Edge   one server span per request (service shield360-edge),
//                    with a shield360.edge.event span event for each finding
//                    (lib/security/runtime-events, edge-traffic, edge-instances)
//   Tetragon         log records with log.source=tetragon that a TracingPolicy
//                    matched (lib/security/runtime-events)
//   OpenShell        one span per sandbox decision (lib/platform/openshell)
//
// Nothing here is anybody's traffic: hosts are on the reserved .example domain,
// clients on the documentation networks of RFC 5737, images and pods invented.
// Like the rest of the seeder these are pure functions of the world and time.
// The seed writes history; the trickle (live.js) writes the same rows a minute
// at a time, so Detections' default 24 hours and Edge's live view stay full.

const { createRng } = require("./random");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

const EDGE_SERVICE = "shield360-edge";
const EDGE_VERSION = "1.4.2";
const CLUSTER = "northwind-prod";

/** The enrolled Edge instances (platform-records.js enrolls the same names). */
const EDGE_INSTANCES = [
	{ name: "edge-prod-1", pod: "shield360-edge-5f7c9d-k2x8p", node: "ip-10-0-1-11.ec2.internal" },
	{ name: "edge-prod-2", pod: "shield360-edge-5f7c9d-r7m4t", node: "ip-10-0-1-12.ec2.internal" },
];

/** What Edge fronts: route name, the app behind it, host, first path segments, methods. */
const EDGE_ROUTES = [
	{ route: "storefront-chat", app: "support-assistant", host: "shop.northwind-demo.example", paths: ["/chat", "/api", "/login"], weight: 6 },
	{ route: "internal-search", app: "internal-search", host: "search.northwind-demo.example", paths: ["/api", "/docs"], weight: 3 },
	{ route: "contracts", app: "contract-reviewer", host: "contracts.northwind-demo.example", paths: ["/api", "/upload"], weight: 2 },
	{ route: "sales-tools", app: "sales-email-drafter", host: "sales.northwind-demo.example", paths: ["/api"], weight: 2 },
	{ route: "analytics", app: "analytics-copilot", host: "analytics.northwind-demo.example", paths: ["/api", "/reports"], weight: 2 },
];

const CLIENTS = [
	{ network: "203.0.113.0/24", ips: ["203.0.113.14", "203.0.113.77", "203.0.113.201"], kind: "scanner", weight: 5 },
	{ network: "198.51.100.0/24", ips: ["198.51.100.23", "198.51.100.140"], kind: "bot", weight: 4 },
	{ network: "192.0.2.0/24", ips: ["192.0.2.45", "192.0.2.180"], kind: "tool", weight: 2 },
];
const VISITOR_NETWORKS = ["198.18.4.0/24", "198.18.21.0/24", "198.18.96.0/24", "198.19.3.0/24", "198.19.77.0/24"];

/**
 * The findings the demo shows: Edge rule, decision, attack categories, rule
 * set rules, inputs by name, and what else the event says. Monitored WAF
 * matches are what block mode would have stopped.
 */
const EDGE_FINDINGS = [
	{ rule: "waf.blocked", decision: "blocked", attacks: "sqli", rules: "942100,942190", blocking: "949110", targets: "ARGS:id", score: 15, weight: 8 },
	{ rule: "waf.blocked", decision: "blocked", attacks: "xss", rules: "941100,941160", blocking: "949110", targets: "ARGS:q", score: 10, weight: 5 },
	{ rule: "waf.blocked", decision: "blocked", attacks: "lfi", rules: "930100,930120", blocking: "949110", targets: "ARGS:file", score: 10, weight: 3 },
	{ rule: "waf.matched", decision: "monitored", attacks: "rce", rules: "932100,932160", targets: "ARGS:cmd", score: 10, weight: 2, route: "contracts" },
	{ rule: "waf.matched", decision: "monitored", attacks: "sqli", rules: "942130", targets: "REQUEST_HEADERS:x-filter", score: 5, weight: 2, route: "contracts" },
	{ rule: "deception.hit", decision: "blocked", decoy: "/admin/backup.zip", path: "/admin", weight: 3 },
	{ rule: "deception.hit", decision: "blocked", decoy: "/.env", path: "/.env", weight: 2 },
	{ rule: "ratelimit.exceeded", decision: "blocked", rateLimit: "login-burst", path: "/login", weight: 4 },
	{ rule: "access.denied", decision: "blocked", feed: "", weight: 2 },
	{ rule: "access.feed", decision: "blocked", feed: "spamhaus-drop", weight: 1 },
	{ rule: "reputation.escalated", decision: "blocked", weight: 2 },
	{ rule: "openapi.violation", decision: "monitored", openapi: { reason: "unknown_parameter", parameter: "debug", operation: "POST /api/orders/lookup" }, weight: 2 },
	{ rule: "budget.exceeded", decision: "blocked", weight: 1 },
];

function edgeResource(instance) {
	return {
		"service.name": EDGE_SERVICE,
		"service.instance.id": instance.name,
		"service.version": EDGE_VERSION,
		"deployment.environment": "production",
		"telemetry.sdk.name": EDGE_SERVICE,
		"k8s.cluster.name": CLUSTER,
		"k8s.namespace.name": "edge",
		"k8s.pod.name": instance.pod,
		"host.name": instance.node,
	};
}

/** One request through Edge at `ts`; a finding makes it an attack on the same span. */
function edgeSpan(rng, ts, finding = null) {
	const instance = rng.pick(EDGE_INSTANCES);
	const front = finding && finding.route ? EDGE_ROUTES.find((r) => r.route === finding.route) : rng.weighted(EDGE_ROUTES.map((r) => [r, r.weight]));
	const client = finding ? rng.weighted(CLIENTS.map((c) => [c, c.weight])) : null;
	const network = client ? client.network : rng.pick(VISITOR_NETWORKS);
	const kind = client ? client.kind : "browser";
	const path = (finding && finding.path) || rng.pick(front.paths);
	const answered = Boolean(finding && finding.decision === "blocked");
	const failed = !finding && rng.chance(0.012);
	const status = answered ? (finding.rule === "ratelimit.exceeded" ? 429 : 403) : failed ? 502 : rng.chance(0.08) ? 304 : 200;
	const upstream = answered ? 0 : rng.int(60, 700);
	const total = upstream + rng.int(1, 6);
	const attributes = {
		"http.request.method": rng.weighted([["GET", 5], ["POST", 4]]),
		"http.response.status_code": String(status),
		"server.address": front.host,
		"shield360.edge.answered": answered ? "true" : "false",
		"shield360.edge.path": path,
		"shield360.edge.route": front.route,
		"shield360.edge.upstream_ms": String(upstream),
		"shield360.rasp.app": front.app,
		"shield360.edge.client.network": network,
		"shield360.edge.client.kind": kind,
	};
	const span = {
		Timestamp: iso(ts),
		TraceId: rng.hex(32),
		SpanId: rng.hex(16),
		ParentSpanId: "",
		TraceState: "",
		SpanName: `${attributes["http.request.method"]} ${front.route}`,
		SpanKind: "SPAN_KIND_SERVER",
		ServiceName: EDGE_SERVICE,
		ResourceAttributes: edgeResource(instance),
		ScopeName: "shield360.edge",
		ScopeVersion: EDGE_VERSION,
		SpanAttributes: attributes,
		Duration: total * 1e6,
		StatusCode: status >= 500 ? "STATUS_CODE_ERROR" : "STATUS_CODE_UNSET",
		StatusMessage: "",
	};
	if (finding) {
		const event = {
			"shield360.edge.rule": finding.rule,
			"shield360.edge.decision": finding.decision,
			"shield360.edge.route": front.route,
			"shield360.edge.path": path,
			"shield360.edge.request_id": rng.hex(16),
			"shield360.rasp.app": front.app,
			"shield360.edge.client.network": client.network,
			"shield360.edge.client.ip": rng.pick(client.ips),
			"shield360.edge.client.kind": client.kind,
		};
		if (finding.attacks) {
			Object.assign(event, {
				"shield360.edge.waf.rules": finding.rules,
				"shield360.edge.waf.attacks": finding.attacks,
				"shield360.edge.waf.mode": finding.decision === "blocked" ? "block" : "monitor",
				"shield360.edge.waf.rule": finding.blocking || "",
				"shield360.edge.waf.score": String(finding.score),
				"shield360.edge.waf.threshold": "5",
				"shield360.edge.waf.paranoia": "1",
				"shield360.edge.waf.targets": finding.targets,
			});
		}
		if (finding.decoy) event["shield360.edge.decoy"] = finding.decoy;
		if (finding.rateLimit) event["shield360.edge.ratelimit.rule"] = finding.rateLimit;
		if (finding.feed) event["shield360.edge.feed"] = finding.feed;
		if (finding.openapi) {
			event["shield360.edge.openapi.reason"] = finding.openapi.reason;
			event["shield360.edge.openapi.parameter"] = finding.openapi.parameter;
			event["shield360.edge.openapi.operation"] = finding.openapi.operation;
		}
		span["Events.Timestamp"] = [iso(ts)];
		span["Events.Name"] = ["shield360.edge.event"];
		span["Events.Attributes"] = [event];
	}
	return span;
}

const pickFinding = (rng) => rng.weighted(EDGE_FINDINGS.map((f) => [f, f.weight]));

/** Requests an hour through Edge, in the seed's last week and in the trickle. */
const EDGE_REQUESTS_PER_HOUR = 60;
const EDGE_TRAFFIC_DAYS = 7;
/** Findings a day: a steady background of probes. */
const EDGE_FINDINGS_PER_DAY = 36;

const TETRAGON_MATCHES = [
	{ event: "process_kprobe", policy: "block-shell-in-app-pods", hook: "security_bprm_check", action: "Sigkill", binary: "/bin/sh", parent: "/usr/local/bin/python3.12", file: "", weight: 3 },
	{ event: "process_kprobe", policy: "sensitive-file-access", hook: "security_file_permission", action: "Post", binary: "/usr/bin/cat", parent: "/bin/bash", file: "/etc/shadow", weight: 2 },
	{ event: "process_kprobe", policy: "sensitive-file-access", hook: "security_file_permission", action: "Post", binary: "/usr/local/bin/node", parent: "/usr/local/bin/node", file: "/var/run/secrets/kubernetes.io/serviceaccount/token", weight: 3 },
	{ event: "process_kprobe", policy: "egress-outside-allowlist", hook: "tcp_connect", action: "Post", binary: "/usr/bin/curl", parent: "/bin/sh", file: "", weight: 4 },
	{ event: "process_lsm", policy: "no-privilege-escalation", hook: "bprm_creds_from_file", action: "Override", binary: "/usr/bin/sudo", parent: "/bin/sh", file: "", weight: 1 },
	{ event: "process_tracepoint", policy: "raw-socket-opened", hook: "sys_enter_socket", action: "Post", binary: "/usr/bin/nc", parent: "/bin/sh", file: "", weight: 1 },
];

const TETRAGON_WORKLOADS = [
	{ workload: "support-assistant", namespace: "ai-apps", image: "registry.northwind-demo.example/support-assistant", node: "ip-10-0-1-11.ec2.internal" },
	{ workload: "contract-reviewer", namespace: "ai-apps", image: "registry.northwind-demo.example/contract-reviewer", node: "ip-10-0-1-12.ec2.internal" },
	{ workload: "internal-search", namespace: "ai-apps", image: "registry.northwind-demo.example/internal-search", node: "ip-10-0-1-13.ec2.internal" },
];

/** One TracingPolicy match, as the collector overlay writes it. */
function tetragonRow(rng, ts) {
	const match = rng.weighted(TETRAGON_MATCHES.map((m) => [m, m.weight]));
	const w = rng.pick(TETRAGON_WORKLOADS);
	const pod = `${w.workload}-6d8f7b-${rng.pick(["x4k9v", "q7w2c", "m3n8d"])}`;
	return {
		Timestamp: iso(ts),
		TraceId: "",
		SpanId: "",
		TraceFlags: 0,
		SeverityText: "INFO",
		SeverityNumber: 9,
		ServiceName: "tetragon",
		Body: `${match.event} ${match.policy} ${match.binary}`,
		ResourceAttributes: { "log.source": "tetragon", "host.name": w.node, "k8s.cluster.name": CLUSTER },
		ScopeName: "tetragon",
		ScopeVersion: "1.3.0",
		LogAttributes: {
			"tetragon.event": match.event,
			"tetragon.policy": match.policy,
			"tetragon.function": match.hook,
			"tetragon.action": match.action,
			"process.executable.path": match.binary,
			"process.parent.executable.path": match.parent,
			"process.pid": String(rng.int(1200, 48000)),
			"process.user.id": match.binary === "/usr/bin/sudo" ? "1000" : "0",
			"file.path": match.file,
			"k8s.namespace.name": w.namespace,
			"k8s.pod.name": pod,
			"k8s.container.name": w.workload,
			"container.image.name": `${w.image}:latest`,
			"k8s.workload.name": w.workload,
			"host.name": w.node,
		},
	};
}

const TETRAGON_PER_DAY = 24;

const SANDBOXES = [
	{ id: "sbx-7f31c2", name: "release-notes-sandbox", agent: "release-notes-writer", host: "ip-10-0-1-11.ec2.internal" },
	{ id: "sbx-21ad90", name: "orders-analyst-sandbox", agent: "orders-analyst", host: "ip-10-0-1-12.ec2.internal" },
];

const SANDBOX_DECISIONS = [
	{ cls: "network", decision: "allow", severity: "info", reason: "destination on the sandbox allow list", host: "api.github.com", port: 443, rule: "allow-github", executable: "/usr/bin/git", weight: 6 },
	{ cls: "http", decision: "allow", severity: "info", reason: "route allowed by policy", host: "orders-db.northwind-demo.example", port: 5432, rule: "allow-orders-replica", executable: "/usr/local/bin/python3.12", method: "POST", weight: 5 },
	{ cls: "network", decision: "deny", severity: "high", reason: "destination not on the sandbox allow list", host: "paste.northwind-demo.example", port: 443, rule: "default-deny", executable: "/usr/bin/curl", weight: 3 },
	{ cls: "file", decision: "deny", severity: "medium", reason: "path outside the sandbox workspace", host: "", port: 0, rule: "workspace-only", executable: "/bin/cat", weight: 2 },
	{ cls: "process", decision: "deny", severity: "high", reason: "binary not allowed in this sandbox", host: "", port: 0, rule: "no-package-managers", executable: "/usr/bin/apt-get", weight: 1 },
];

const POLICY_HASH = "9c41f07be2d6a35c";

function sandboxSpan(rng, ts, { policy = false } = {}) {
	const sandbox = rng.pick(SANDBOXES);
	const d = policy ? { cls: "config", decision: "other", severity: "info", reason: "policy loaded", host: "", port: 0, rule: "", executable: "" } : rng.weighted(SANDBOX_DECISIONS.map((x) => [x, x.weight]));
	const attributes = {
		"openshell.event.class": d.cls,
		"openshell.decision": d.decision,
		"openshell.severity": d.severity,
		"openshell.reason": d.reason,
		"openshell.destination.host": d.host,
		"openshell.destination.port": String(d.port),
		"openshell.http.method": d.method || "",
		"openshell.process.executable": d.executable,
		"openshell.agent": sandbox.agent,
		"openshell.policy.rule": d.rule,
		"openshell.policy.engine": "opa",
		"openshell.policy.hash": POLICY_HASH,
		"openshell.policy.changed": policy ? "true" : "false",
		"openshell.sandbox.id": sandbox.id,
		"openshell.sandbox.name": sandbox.name,
		"openshell.version": "0.6.1",
		"openshell.ocsf.version": "1.4.0",
	};
	return {
		Timestamp: iso(ts),
		TraceId: rng.hex(32),
		SpanId: rng.hex(16),
		ParentSpanId: "",
		TraceState: "",
		SpanName: `openshell.${d.cls}`,
		SpanKind: "SPAN_KIND_INTERNAL",
		ServiceName: "openshell",
		ResourceAttributes: { "service.name": "openshell", "deployment.environment": "production", "host.name": sandbox.host },
		ScopeName: "shield360.collector.openshell",
		ScopeVersion: "1.14.2",
		SpanAttributes: attributes,
		Duration: rng.int(1, 40) * 1e6,
		StatusCode: "STATUS_CODE_UNSET",
		StatusMessage: "",
	};
}

const SANDBOX_DECISIONS_PER_DAY = 30;

/** A moment `spread` before now, never in the last minute, so the seed and the first trickle slice do not overlap. */
const before = (rng, now, spread) => now - MINUTE - rng.int(0, spread);

/** The seeded history of all three sources. */
function runtimeSecurityTelemetry(world, { now, days }) {
	const rng = createRng(`${world.seed}:runtime-security`);
	const spans = [];
	const logs = [];
	const trafficSpan = EDGE_TRAFFIC_DAYS * DAY;
	const requests = Math.round((EDGE_REQUESTS_PER_HOUR * trafficSpan) / HOUR);
	for (let i = 0; i < requests; i++) spans.push(edgeSpan(rng, now - MINUTE - Math.round((i / requests) * trafficSpan)));
	const history = days * DAY;
	for (let i = Math.round(EDGE_FINDINGS_PER_DAY * days); i > 0; i--) spans.push(edgeSpan(rng, before(rng, now, history), pickFinding(rng)));
	// A burst this morning, so the chart has a story: one scanner network probing the storefront.
	const burst = now - rng.int(3, 7) * HOUR;
	for (let i = 0; i < 40; i++) spans.push(edgeSpan(rng, burst + i * 20 * 1000, EDGE_FINDINGS[i % 3]));
	for (const finding of EDGE_FINDINGS) spans.push(edgeSpan(rng, before(rng, now, 20 * HOUR), finding));
	for (let i = Math.round(TETRAGON_PER_DAY * days); i > 0; i--) logs.push(tetragonRow(rng, before(rng, now, history)));
	for (let i = 0; i < 12; i++) logs.push(tetragonRow(rng, before(rng, now, 20 * HOUR)));
	for (let i = Math.round(SANDBOX_DECISIONS_PER_DAY * days); i > 0; i--) spans.push(sandboxSpan(rng, before(rng, now, history)));
	for (let i = 0; i < 12; i++) spans.push(sandboxSpan(rng, before(rng, now, 20 * HOUR)));
	spans.push(sandboxSpan(rng, now - 2 * DAY, { policy: true }), sandboxSpan(rng, now - 9 * HOUR, { policy: true }));
	return { spans, logs };
}

/** The same sources for one slice of the trickle (from, to]. */
function liveRuntimeSecurity(rng, { from, to, callMoments, countIn, hours }) {
	const spans = [];
	const logs = [];
	for (const ts of callMoments(rng, from, to, EDGE_REQUESTS_PER_HOUR)) spans.push(edgeSpan(rng, ts));
	const at = () => from + rng.int(1, Math.max(1, to - from));
	for (let i = countIn(rng, EDGE_FINDINGS_PER_DAY, hours, from, to); i > 0; i--) spans.push(edgeSpan(rng, at(), pickFinding(rng)));
	for (let i = countIn(rng, TETRAGON_PER_DAY, hours, from, to); i > 0; i--) logs.push(tetragonRow(rng, at()));
	for (let i = countIn(rng, SANDBOX_DECISIONS_PER_DAY, hours, from, to); i > 0; i--) spans.push(sandboxSpan(rng, at()));
	return { spans, logs };
}

module.exports = { EDGE_SERVICE, EDGE_VERSION, EDGE_INSTANCES, EDGE_ROUTES, CLUSTER, runtimeSecurityTelemetry, liveRuntimeSecurity, edgeSpan };
