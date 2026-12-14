// SHIELD: the demo's infrastructure — what Northwind's Kubernetes cluster and
// one server outside it report, so Infrastructure → Kubernetes, Logs and
// Costs → Compute show something real-shaped:
//
//   otel_metrics_gauge   pod and node CPU and memory (kubeletstats), pod
//                        requests and limits and node capacity (k8s_cluster)
//   otel_metrics_sum     the batch server's CPU time and memory (hostmetrics)
//   otel_traces          the apps' requests, by route and customer, on the
//                        pods and server that served them; and database and
//                        HTTP calls with their call site, for Cost of code
//   otel_logs            the apps' logs
//   shield360_vendor_costs_v2  the AWS bill for the cluster, the server and
//                        the managed services, by project
//
// Shaped on purpose: support-assistant reserves far more than it uses,
// sales-email-drafter uses more than it reserves, and contract-reviewer's
// memory spikes every night while a batch review runs — so "What makes pods
// big" and "What runs at the peak" each have something to say. Per-minute
// readings for the last two days only: enough for the default 24-hour view,
// and small enough for the nightly reset.

const { createRng } = require("./random");
const { isRoughRelease, releaseOf } = require("./world");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const iso = (ms) => new Date(ms).toISOString();
const day = (ms) => iso(ms).slice(0, 10);

/** How far back the per-minute readings go. */
const INFRA_DAYS = 2;
const CLUSTER = "northwind-prod";
/** SHIELD: counters written by the trickle count from here, so they only ever rise. */
const COUNTER_EPOCH = Date.UTC(2026, 0, 1);
/**
 * SHIELD: errors in seeded telemetry end this long before now, past the 15
 * minutes the app's issue scanner reads, and the trickle writes none: the
 * scanner raises an alert for each new error, and the demo's issues are records
 * of their own (platform-records.js), counted from these exceptions.
 */
const ERROR_QUIET_MS = 20 * MINUTE;
const NODES = [
	{ name: "ip-10-0-1-11.ec2.internal", cpu: 3.92, mem: 15.2 * GIB },
	{ name: "ip-10-0-1-12.ec2.internal", cpu: 3.92, mem: 15.2 * GIB },
	{ name: "ip-10-0-1-13.ec2.internal", cpu: 3.92, mem: 15.2 * GIB },
];
/** The server outside Kubernetes: invoice-extractor's batch runner. */
const SERVER = { name: "batch-runner-01", cores: 2, mem: 8 * GIB, service: "invoice-extractor" };

/**
 * The workloads. cpu and mem are typical use per pod (a range the day moves
 * through); requests are what each pod reserves.
 */
const WORKLOADS = [
	{ app: "support-assistant", ns: "ai-apps", pods: 2, cpuReq: 1, memReq: 2 * GIB, cpuLim: 2, memLim: 4 * GIB, cpu: [0.12, 0.32], mem: [520 * MIB, 690 * MIB] },
	{
		app: "contract-reviewer",
		ns: "ai-apps",
		pods: 1,
		cpuReq: 0.5,
		memReq: 1 * GIB,
		cpuLim: 1,
		memLim: 2 * GIB,
		cpu: [0.08, 0.26],
		mem: [360 * MIB, 450 * MIB],
		// Every night at 02:00 UTC a bulk review loads whole contracts.
		spike: { hour: 2, minutes: 13, cpu: 0.85, mem: 1.8 * GIB },
	},
	{ app: "sales-email-drafter", ns: "ai-apps", pods: 1, cpuReq: 0.25, memReq: 512 * MIB, cpuLim: 1, memLim: 1 * GIB, cpu: [0.22, 0.44], mem: [300 * MIB, 410 * MIB] },
	{ app: "analytics-copilot", ns: "ai-apps", pods: 2, cpuReq: 0.5, memReq: 1 * GIB, cpuLim: 1, memLim: 2 * GIB, cpu: [0.2, 0.42], mem: [580 * MIB, 790 * MIB] },
	{ app: "internal-search", ns: "ai-apps", pods: 1, cpuReq: 0.5, memReq: 1 * GIB, cpuLim: 1, memLim: 2 * GIB, cpu: [0.18, 0.4], mem: [480 * MIB, 740 * MIB] },
	{ app: "shield360-node-agent", ns: "shield360-system", daemonset: true, pods: 3, cpuReq: 0.05, memReq: 128 * MIB, cpuLim: 0.2, memLim: 256 * MIB, cpu: [0.01, 0.035], mem: [62 * MIB, 104 * MIB] },
	// SHIELD: Shield360 Edge's two instances; runtime-security.js names the same pods on its spans.
	{ app: "shield360-edge", ns: "edge", pods: 2, names: ["shield360-edge-5f7c9d-k2x8p", "shield360-edge-5f7c9d-r7m4t"], cpuReq: 0.5, memReq: 1 * GIB, cpuLim: 1, memLim: 2 * GIB, cpu: [0.05, 0.14], mem: [210 * MIB, 340 * MIB] },
];

/** Each app's routes and how often they are called (weights). */
const ROUTES = {
	"support-assistant": [["POST /v1/tickets/{id}/reply", 6], ["GET /v1/tickets/{id}/history", 3], ["POST /v1/tickets/triage", 1]],
	"contract-reviewer": [["POST /v1/contracts/review", 8], ["GET /v1/contracts/{id}", 2]],
	"sales-email-drafter": [["POST /v1/drafts", 7], ["POST /v1/drafts/{id}/rewrite", 3]],
	"analytics-copilot": [["POST /v1/questions", 6], ["GET /v1/reports/{id}", 4]],
	"internal-search": [["GET /v1/search", 9], ["POST /v1/index/refresh", 1]],
	"invoice-extractor": [["POST /v1/invoices/extract", 10]],
};
/** Northwind sells to these customers; their requests are tagged with them. */
const CUSTOMERS = [["acme-logistics", 5], ["globex-retail", 3], ["initech-finance", 2], ["umbrella-health", 1]];

/**
 * Database and HTTP calls made from the code the seeded scans flag
 * (code-scans.js), with their call site, so Cost of code can rank those
 * findings by what they cost. Calls per request and how long each takes.
 */
const CALL_SITES = [
	{ app: "support-assistant", route: "GET /v1/tickets/{id}/history", name: "SELECT tickets", db: "postgresql", file: "dist/tickets/history.js", line: 42, calls: 12, ms: [3, 9] },
	{ app: "analytics-copilot", route: "GET /v1/reports/{id}", name: "SELECT * FROM events", db: "postgresql", file: "app/reports/builder.py", line: 118, calls: 1, ms: [60, 220] },
	{ app: "internal-search", route: "POST /v1/index/refresh", name: "GET", http: "https://api.northwind-demo.invalid/docs/{id}", file: "dist/index/refresh.js", line: 27, calls: 40, ms: [20, 70] },
	{ app: "invoice-extractor", route: "POST /v1/invoices/extract", name: "SELECT * FROM invoices", db: "postgresql", file: "extractor/store.py", line: 64, calls: 1, ms: [15, 45] },
];

/**
 * SHIELD: what else a route calls, so APM and the service map have databases,
 * external hosts and service-to-service edges to draw.
 */
const ROUTE_CALLS = {
	"POST /v1/tickets/{id}/reply": { db: "SELECT tickets", external: "api.openai.com", downstream: "internal-search" },
	"POST /v1/tickets/triage": { db: "UPDATE tickets" },
	"POST /v1/contracts/review": { db: "INSERT reviews", external: "api.anthropic.com", downstream: "internal-search" },
	"GET /v1/contracts/{id}": { db: "SELECT contracts" },
	"POST /v1/drafts": { db: "INSERT drafts", external: "api.openai.com" },
	"POST /v1/drafts/{id}/rewrite": { external: "api.openai.com" },
	"POST /v1/questions": { db: "SELECT warehouse", external: "api.openai.com", downstream: "internal-search" },
	"GET /v1/search": { db: "SELECT chunks" },
	"POST /v1/invoices/extract": { external: "generativelanguage.googleapis.com" },
};
/** SHIELD: the route of the flag experiment (platform-records.js), stamped as the SDKs stamp a variation. */
const FLAG_ROUTE = "POST /v1/tickets/{id}/reply";
const FLAG_KEY = "summarize-with-haiku";

/** SHIELD: what goes wrong in each app: exceptions the seed records, which Issues counts. */
const APP_ERRORS = {
	"support-assistant": [
		{ type: "UpstreamTimeout", message: "model call timed out after 30s", culprit: "draftReply (src/tickets/reply.ts)", frames: ["draftReply (src/tickets/reply.ts)", "handleReply (src/api/handlers.ts)"], weight: 3 },
		{ type: "TicketNotFound", message: "ticket not found", culprit: "loadTicket (src/tickets/history.ts)", frames: ["loadTicket (src/tickets/history.ts)"], weight: 1 },
	],
	"contract-reviewer": [{ type: "ClauseParseError", message: "could not parse clause table on page 12", culprit: "parse_clauses (review/parser.py)", frames: ["parse_clauses (review/parser.py)", "review_clause (review/clauses.py)"], weight: 2 }],
	"sales-email-drafter": [{ type: "TypeError", message: "Cannot read properties of undefined (reading 'domain')", culprit: "enrichCompany (src/drafts/enrich.ts)", frames: ["enrichCompany (src/drafts/enrich.ts)", "composeDraft (src/drafts/compose.ts)"], weight: 2 }],
	"analytics-copilot": [{ type: "QueryTimeout", message: "warehouse query cancelled after 60s", culprit: "run_sql (app/reports/nl_query.py)", frames: ["run_sql (app/reports/nl_query.py)", "answer (app/insights/summarise.py)"], weight: 2 }],
	"internal-search": [{ type: "RangeError", message: "embedding dimension mismatch", culprit: "embedChunks (src/index/refresh.ts)", frames: ["embedChunks (src/index/refresh.ts)"], weight: 1 }],
	"invoice-extractor": [{ type: "ValidationError", message: "invoice total does not match line items", culprit: "extract_fields (extractor/store.py)", frames: ["extract_fields (extractor/store.py)", "handle_upload (extractor/queue.py)"], weight: 2 }],
};

const podNameOf = (rng, w, i) => (w.names ? w.names[i] : w.daemonset ? `${w.app}-${rng.hex(5)}` : `${w.app}-7d9f8b6c5-${rng.hex(5)}`);

/** 0..1 through the working day (UTC), so charts move like a real day. */
function dayShape(ms) {
	const h = new Date(ms).getUTCHours() + new Date(ms).getUTCMinutes() / 60;
	return 0.5 + 0.5 * Math.sin(((h - 9) / 24) * 2 * Math.PI);
}

const lerp = ([lo, hi], t) => lo + (hi - lo) * t;

function gauge(resource, name, unit, ts, value, attributes = {}) {
	return {
		ResourceAttributes: resource,
		ServiceName: "",
		ScopeName: name.startsWith("k8s.container.") || name.startsWith("k8s.node.allocatable") ? "otelcol/k8sclusterreceiver" : "otelcol/kubeletstatsreceiver",
		MetricName: name,
		MetricUnit: unit,
		Attributes: attributes,
		StartTimeUnix: iso(ts),
		TimeUnix: iso(ts),
		Value: value,
	};
}

function sum(resource, name, unit, ts, value, attributes, start, monotonic = name === "system.cpu.time") {
	return {
		ResourceAttributes: resource,
		ServiceName: "",
		ScopeName: "otelcol/hostmetricsreceiver",
		MetricName: name,
		MetricUnit: unit,
		Attributes: attributes,
		StartTimeUnix: iso(start),
		TimeUnix: iso(ts),
		Value: value,
		AggregationTemporality: 2,
		IsMonotonic: monotonic,
	};
}

/** The pods, placed on nodes, each with a stable name and uid. */
function placePods(rng) {
	const pods = [];
	let slot = 0;
	for (const w of WORKLOADS) {
		for (let i = 0; i < w.pods; i++) {
			const node = w.daemonset ? NODES[i % NODES.length] : NODES[slot++ % NODES.length];
			pods.push({ w, name: podNameOf(rng, w, i), uid: `${rng.hex(8)}-${rng.hex(4)}-${rng.hex(4)}-${rng.hex(4)}-${rng.hex(12)}`, node, rng: rng.fork(`pod:${w.app}:${i}`) });
		}
	}
	return pods;
}

function podResource(p) {
	return {
		"k8s.cluster.name": CLUSTER,
		"k8s.namespace.name": p.w.ns,
		"k8s.node.name": p.node.name,
		"k8s.pod.name": p.name,
		"k8s.pod.uid": p.uid,
		...(p.w.daemonset ? { "k8s.daemonset.name": p.w.app } : { "k8s.deployment.name": p.w.app }),
	};
}

/** A pod's CPU and memory at one minute. */
function podUse(p, ts) {
	const t = dayShape(ts);
	const jitter = 0.85 + p.rng.next() * 0.3;
	let cpu = lerp(p.w.cpu, t) * jitter;
	let mem = lerp(p.w.mem, t) * (0.95 + p.rng.next() * 0.1);
	const s = p.w.spike;
	if (s) {
		const d = new Date(ts);
		const minutes = (d.getUTCHours() - s.hour) * 60 + d.getUTCMinutes();
		if (minutes >= 0 && minutes < s.minutes) {
			// A ramp up and down, so the peak reads as a job, not a glitch.
			const shape = Math.sin((Math.PI * (minutes + 0.5)) / s.minutes);
			cpu = Math.max(cpu, s.cpu * shape);
			mem = Math.max(mem, s.mem * (0.6 + 0.4 * shape));
		}
	}
	return { cpu, mem };
}

const nodeResource = (n) => ({ "k8s.cluster.name": CLUSTER, "k8s.node.name": n.name, "host.name": n.name });
const serverResource = { "host.name": SERVER.name, "os.type": "linux", "host.arch": "amd64" };

/**
 * One minute of the cluster and the server. SHIELD: a function of its own, so
 * the trickle (liveInfra) writes the same rows the seed does.
 */
function minuteMetrics(rng, pods, ts, gaugeRows, sumRows, cpuTime, start) {
	const perNode = new Map(NODES.map((n) => [n.name, { cpu: 0.12, mem: 1.4 * GIB }]));
	for (const p of pods) {
		const r = podResource(p);
		const use = podUse(p, ts);
		gaugeRows.push(gauge(r, "k8s.pod.cpu.usage", "{cpu}", ts, Math.round(use.cpu * 10000) / 10000));
		gaugeRows.push(gauge(r, "k8s.pod.memory.working_set", "By", ts, Math.round(use.mem)));
		const c = { ...r, "k8s.container.name": p.w.app };
		gaugeRows.push(gauge(c, "k8s.container.cpu_request", "{cpu}", ts, p.w.cpuReq));
		gaugeRows.push(gauge(c, "k8s.container.memory_request", "By", ts, p.w.memReq));
		gaugeRows.push(gauge(c, "k8s.container.cpu_limit", "{cpu}", ts, p.w.cpuLim));
		gaugeRows.push(gauge(c, "k8s.container.memory_limit", "By", ts, p.w.memLim));
		const n = perNode.get(p.node.name);
		n.cpu += use.cpu;
		n.mem += use.mem;
	}
	const fiveMinute = ts % (5 * MINUTE) === 0;
	NODES.forEach((node, i) => {
		const r = nodeResource(node);
		const n = perNode.get(node.name);
		gaugeRows.push(gauge(r, "k8s.node.cpu.usage", "{cpu}", ts, Math.round(n.cpu * 10000) / 10000));
		gaugeRows.push(gauge(r, "k8s.node.memory.working_set", "By", ts, Math.round(n.mem)));
		gaugeRows.push(gauge(r, "k8s.node.memory.available", "By", ts, Math.round(node.mem - n.mem)));
		gaugeRows.push(gauge(r, "k8s.node.allocatable_cpu", "{cpu}", ts, node.cpu));
		gaugeRows.push(gauge(r, "k8s.node.allocatable_memory", "By", ts, node.mem));
		if (fiveMinute) {
			gaugeRows.push(gauge(r, "k8s.node.filesystem.usage", "By", ts, 41 * GIB + rng.int(0, 2 * GIB)));
			gaugeRows.push(gauge(r, "k8s.node.filesystem.capacity", "By", ts, 100 * GIB));
			// SHIELD: as the host collector reports them, for Infrastructure's hosts.
			gaugeRows.push(gauge(r, "system.cpu.utilization", "1", ts, Math.round((n.cpu / node.cpu) * 10000) / 10000));
			gaugeRows.push(gauge(r, "system.memory.utilization", "1", ts, Math.round((n.mem / node.mem) * 10000) / 10000));
			gaugeRows.push(gauge(r, "system.filesystem.utilization", "1", ts, 0.41 + i * 0.03));
			const seconds = (ts - COUNTER_EPOCH) / 1000;
			sumRows.push(sum(r, "system.network.io", "By", ts, Math.round((180_000 + i * 40_000) * seconds), { device: "eth0", direction: "receive" }, COUNTER_EPOCH, true));
			sumRows.push(sum(r, "system.network.io", "By", ts, Math.round((95_000 + i * 25_000) * seconds), { device: "eth0", direction: "transmit" }, COUNTER_EPOCH, true));
		}
	});
	// The batch server: busy in the working day, two cores, 8 GiB.
	const busy = 0.15 + 0.55 * dayShape(ts);
	for (let core = 0; core < SERVER.cores; core++) cpuTime[core] += 60 * busy * (0.9 + rng.next() * 0.2);
	for (let core = 0; core < SERVER.cores; core++) {
		sumRows.push(sum(serverResource, "system.cpu.time", "s", ts, Math.round(cpuTime[core] * 100) / 100, { cpu: `cpu${core}`, state: "user" }, start));
		sumRows.push(sum(serverResource, "system.cpu.time", "s", ts, Math.round(((ts - start) / 1000 - cpuTime[core]) * 100) / 100, { cpu: `cpu${core}`, state: "idle" }, start));
	}
	const used = SERVER.mem * (0.3 + 0.35 * busy);
	const cached = 1.4 * GIB;
	const buffered = 0.2 * GIB;
	for (const [state, value] of [["used", used], ["cached", cached], ["buffered", buffered], ["free", SERVER.mem - used - cached - buffered]]) {
		sumRows.push(sum(serverResource, "system.memory.usage", "By", ts, Math.round(value), { state }, start));
	}
}

function metrics(rng, ctx, pods) {
	const gaugeRows = [];
	const sumRows = [];
	const from = Math.floor((ctx.now - INFRA_DAYS * DAY) / MINUTE) * MINUTE;
	const cpuTime = [0, 0];
	for (let ts = from; ts < ctx.now; ts += MINUTE) minuteMetrics(rng, pods, ts, gaugeRows, sumRows, cpuTime, from);
	return { gaugeRows, sumRows };
}

function span(rng, base) {
	return {
		TraceId: rng.hex(32),
		SpanId: rng.hex(16),
		ParentSpanId: "",
		TraceState: "",
		ScopeName: "shield360.otel",
		ScopeVersion: "1.36.0",
		StatusCode: "STATUS_CODE_OK",
		StatusMessage: "",
		...base,
	};
}

/** Where each app's requests run: its pods, or the server for the batch runner. */
function hostsOf(pods) {
	const hosts = new Map();
	for (const p of pods) if (!p.w.daemonset) hosts.set(p.w.app, [...(hosts.get(p.w.app) ?? []), p]);
	hosts.set(SERVER.service, [{ name: SERVER.name }]);
	return hosts;
}

const resourceOf = (app, host, ts) => ({
	"service.name": app,
	"deployment.environment": "production",
	"telemetry.sdk.name": "shield360",
	"host.name": host.name,
	// SHIELD: the release it was running, for Releases and deploy markers.
	...(RELEASED.has(app) ? { "service.version": releaseOf(app, ts) } : {}),
	...(host.uid ? { "k8s.pod.name": host.name, "k8s.namespace.name": host.w.ns, "k8s.cluster.name": CLUSTER } : {}),
});
const RELEASED = new Set(Object.keys(ROUTES));

function logRow(ts, app, host, level, body, traceId, spanId, attributes = {}) {
	return {
		Timestamp: iso(ts),
		TraceId: traceId,
		SpanId: spanId,
		TraceFlags: 1,
		SeverityText: level,
		SeverityNumber: { DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17 }[level],
		ServiceName: app,
		Body: body,
		ResourceAttributes: resourceOf(app, host, ts),
		ScopeName: "shield360.logs",
		LogAttributes: attributes,
	};
}

/**
 * One request to `app` at `ts`, with what it calls and its logs, into `out`.
 * SHIELD: `errors` allows exception events and error logs; without it a failure
 * is a warning (ERROR_QUIET_MS).
 */
function oneRequest(r, app, ts, hosts, out, errors) {
	const host = r.pick(hosts.get(app));
	const route = r.weighted(ROUTES[app]);
	const [method, path] = route.split(" ");
	const customer = r.weighted(CUSTOMERS.map(([c, w]) => [c, w]).concat([["", 2]]));
	const rough = isRoughRelease(app, ts);
	const failed = r.chance(rough ? 0.03 : 0.012);
	const ms = Math.round(r.int(120, 1400) * (rough ? 1.25 : 1));
	const client = (name, attributes, duration, parent) =>
		span(r, { TraceId: parent.TraceId, ParentSpanId: parent.SpanId, Timestamp: iso(ts + 1), SpanName: name, SpanKind: "SPAN_KIND_CLIENT", ServiceName: app, ResourceAttributes: resourceOf(app, host, ts), SpanAttributes: attributes, Duration: duration * 1e6 });
	const server = span(r, {
		Timestamp: iso(ts),
		SpanName: route,
		SpanKind: "SPAN_KIND_SERVER",
		ServiceName: app,
		ResourceAttributes: resourceOf(app, host, ts),
		SpanAttributes: {
			"http.request.method": method,
			"http.route": path,
			"http.response.status_code": failed ? "500" : "200",
			...(customer ? { "shield360.customer.tenant_id": customer } : {}),
			...(route === FLAG_ROUTE ? { [`shield360.flag.${FLAG_KEY}`]: r.pick(["on", "off"]) } : {}),
		},
		Duration: ms * 1e6,
		StatusCode: failed ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK",
	});
	out.spans.push(server);
	for (const site of CALL_SITES) {
		if (site.app !== app || site.route !== route) continue;
		for (let c = 0; c < site.calls; c++) {
			out.spans.push(
				span(r, {
					TraceId: server.TraceId,
					ParentSpanId: server.SpanId,
					Timestamp: iso(ts + c * 5),
					SpanName: site.name,
					SpanKind: "SPAN_KIND_CLIENT",
					ServiceName: app,
					ResourceAttributes: resourceOf(app, host, ts),
					SpanAttributes: {
						...(site.db ? { "db.system": site.db, "db.statement": site.name } : { "http.request.method": site.name, "url.full": site.http }),
						"code.file.path": site.file,
						"code.line.number": String(site.line),
					},
					Duration: r.int(site.ms[0], site.ms[1]) * 1e6,
				})
			);
		}
	}
	const calls = ROUTE_CALLS[route];
	if (calls?.db) out.spans.push(client(calls.db, { "db.system": "postgresql", "db.statement": calls.db, "server.address": "orders-db.northwind-demo.example" }, Math.max(2, Math.round(ms * 0.15)), server));
	if (calls?.external) out.spans.push(client(`POST ${calls.external}`, { "http.request.method": "POST", "server.address": calls.external, "http.response.status_code": "200" }, Math.max(5, Math.round(ms * 0.7)), server));
	if (calls?.downstream) {
		const call = client(`GET ${calls.downstream}`, { "http.request.method": "GET", "server.address": `${calls.downstream}.ai-apps.svc`, "http.response.status_code": "200" }, Math.max(6, Math.round(ms * 0.1)), server);
		out.spans.push(call);
		const target = r.pick(hosts.get(calls.downstream));
		out.spans.push(
			span(r, {
				TraceId: server.TraceId,
				ParentSpanId: call.SpanId,
				Timestamp: iso(ts + 2),
				SpanName: "GET /v1/search",
				SpanKind: "SPAN_KIND_SERVER",
				ServiceName: calls.downstream,
				ResourceAttributes: resourceOf(calls.downstream, target, ts),
				SpanAttributes: { "http.request.method": "GET", "http.route": "/v1/search", "http.response.status_code": "200" },
				Duration: Math.max(4, Math.round(ms * 0.08)) * 1e6,
			})
		);
	}
	const attributes = { "http.route": path, ...(customer ? { "shield360.customer.tenant_id": customer } : {}) };
	if (failed && errors) {
		const e = r.weighted(APP_ERRORS[app].map((x) => [x, x.weight]));
		const stack = `${e.type}: ${e.message}\n${e.frames.map((f) => `    at ${f}`).join("\n")}`;
		const at = iso(ts + ms);
		server["Events.Timestamp"] = [at];
		server["Events.Name"] = ["exception"];
		server["Events.Attributes"] = [{ "exception.type": e.type, "exception.message": e.message, "exception.stacktrace": stack }];
		server.StatusMessage = e.message;
		out.logs.push(logRow(ts + ms, app, host, "ERROR", `${e.type}: ${e.message}`, server.TraceId, server.SpanId, { ...attributes, "exception.type": e.type, "exception.message": e.message, "exception.stacktrace": stack }));
	} else if (failed) {
		out.logs.push(logRow(ts + ms, app, host, "WARN", `${route} failed: upstream model provider returned 529 overloaded`, server.TraceId, server.SpanId, attributes));
	} else if (r.chance(0.25)) {
		out.logs.push(logRow(ts + ms, app, host, "INFO", `${route} served in ${ms} ms`, server.TraceId, server.SpanId, attributes));
	}
	if (r.chance(0.02)) out.logs.push(logRow(ts, app, host, "WARN", `slow upstream: ${route} waited ${ms + r.int(800, 3000)} ms for the model`, server.TraceId, server.SpanId));
}

/** The apps' requests, a call or two inside some of them, and their logs. */
function requests(rng, ctx, pods) {
	const out = { spans: [], logs: [] };
	const { spans, logs } = out;
	const from = ctx.now - INFRA_DAYS * DAY;
	const quiet = ctx.now - ERROR_QUIET_MS;
	const hosts = hostsOf(pods);
	const log = (ts, app, host, level, body, traceId, spanId) => logs.push(logRow(ts, app, host, level, body, traceId, spanId));
	for (const app of Object.keys(ROUTES)) {
		if (!hosts.get(app)?.length) continue;
		const r = rng.fork(`requests:${app}`);
		// About one request every two minutes, busier in the day.
		for (let ts = from; ts < ctx.now; ts += r.int(60, 180) * 1000) {
			if (r.next() > 0.35 + 0.65 * dayShape(ts)) continue;
			oneRequest(r, app, ts, hosts, out, ts < quiet);
		}
	}

	// contract-reviewer's nightly bulk review: one long request that holds
	// every contract in memory while the pod's memory spikes.
	const reviewer = (hosts.get("contract-reviewer") ?? [])[0];
	if (reviewer) {
		for (let d = INFRA_DAYS; d >= 0; d--) {
			const start = Date.UTC(new Date(ctx.now - d * DAY).getUTCFullYear(), new Date(ctx.now - d * DAY).getUTCMonth(), new Date(ctx.now - d * DAY).getUTCDate(), 2, 0);
			if (start < from || start + 13 * MINUTE > ctx.now) continue;
			const s = span(rng, {
				Timestamp: iso(start),
				SpanName: "POST /v1/contracts/bulk-review",
				SpanKind: "SPAN_KIND_SERVER",
				ServiceName: "contract-reviewer",
				ResourceAttributes: resourceOf("contract-reviewer", reviewer, start),
				SpanAttributes: { "http.request.method": "POST", "http.route": "/v1/contracts/bulk-review", "http.response.status_code": "200" },
				Duration: 13 * MINUTE * 1e6,
			});
			spans.push(s);
			log(start, "contract-reviewer", reviewer, "INFO", "bulk review started: 1,840 contracts loaded", s.TraceId, s.SpanId);
			log(start + 13 * MINUTE, "contract-reviewer", reviewer, "INFO", "bulk review finished in 13m02s", s.TraceId, s.SpanId);
		}
	}
	return { spans, logs };
}

/** The AWS bill for the cluster, the batch server and the managed services, by project (cost allocation tag). */
function bill(rng, ctx) {
	const rows = [];
	const base = { database_config_id: ctx.tenant, connector_id: "demo-connector", source: "aws_costs", product: "Amazon Web Services", user: "", key_id: "", currency: "USD", unit: "usd" };
	const lines = [
		// The cluster's three nodes, under a Savings Plan: below list price.
		["northwind-prod", "Amazon Elastic Compute Cloud - Compute", [11.2, 11.8]],
		["northwind-prod", "Amazon Elastic Container Service for Kubernetes", [2.4, 2.4]],
		["northwind-prod", "EC2 - Other", [1.6, 2.1]],
		["invoice-extractor", "Amazon Elastic Compute Cloud - Compute", [2.2, 2.4]],
		["support-assistant", "Amazon Relational Database Service", [9.4, 9.8]],
		["internal-search", "Amazon ElastiCache", [3.1, 3.3]],
		["marketing-site", "Amazon CloudFront", [2.6, 3.9]],
	];
	for (let d = 7; d >= 1; d--) {
		const date = day(Date.UTC(new Date(ctx.now - d * DAY).getUTCFullYear(), new Date(ctx.now - d * DAY).getUTCMonth(), new Date(ctx.now - d * DAY).getUTCDate()));
		for (const [project, item, [lo, hi]] of lines) {
			const amount = Math.round(rng.float(lo, hi + 0.0001) * 100) / 100;
			rows.push({ ...base, day: date, project, item, amount, quantity: Math.round(amount * 1000) });
		}
	}
	return rows;
}

function buildInfraTelemetry(world, ctx) {
	const rng = createRng(`${world.seed}:infra`);
	const pods = placePods(rng.fork("pods"));
	const { gaugeRows, sumRows } = metrics(rng.fork("metrics"), ctx, pods);
	const { spans, logs } = requests(rng.fork("requests"), ctx, pods);
	return {
		otel_metrics_gauge: gaugeRows,
		otel_metrics_sum: sumRows,
		otel_logs: logs,
		infraSpans: spans,
		awsBill: bill(rng.fork("bill"), ctx),
	};
}

/** Requests an hour per app in the trickle: about the seed's daytime rate. */
const LIVE_REQUESTS_PER_APP_PER_HOUR = 24;

/**
 * SHIELD: one slice (from, to] of what buildInfraTelemetry writes for two days:
 * every minute's metrics and the requests in it, no errors. The pods are the
 * seed's: their names follow from the seed alone.
 */
function liveInfra(world, { from, to, callMoments }) {
	const rng = createRng(`${world.seed}:infra:live:${from}:${to}`);
	const pods = placePods(createRng(`${world.seed}:infra`).fork("pods"));
	for (const p of pods) p.rng = rng.fork(p.name);
	const gaugeRows = [];
	const sumRows = [];
	const cpuTime = [0.4, 0.4].map((share) => (share * (from - COUNTER_EPOCH)) / 1000);
	for (let m = Math.floor(from / MINUTE) + 1; m * MINUTE <= to; m++) minuteMetrics(rng, pods, m * MINUTE, gaugeRows, sumRows, cpuTime, COUNTER_EPOCH);
	const out = { spans: [], logs: [] };
	const hosts = hostsOf(pods);
	for (const app of Object.keys(ROUTES)) {
		for (const ts of callMoments(rng, from, to, LIVE_REQUESTS_PER_APP_PER_HOUR)) oneRequest(rng, app, ts, hosts, out, false);
	}
	return { gauge: gaugeRows, sum: sumRows, spans: out.spans, logs: out.logs };
}

const CUSTOMER_NAMES = CUSTOMERS.map(([name]) => name);

module.exports = { buildInfraTelemetry, liveInfra, WORKLOADS, CALL_SITES, CLUSTER, SERVER, INFRA_DAYS, NODES, APP_ERRORS, CUSTOMER_NAMES, ERROR_QUIET_MS };
