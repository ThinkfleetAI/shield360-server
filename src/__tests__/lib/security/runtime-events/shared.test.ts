import {
	buildEdgeActorsQuery,
	EDGE_RULES_OF,
	toEdgeActor,
	EDGE_RULES,
	buildEdgeInsightQueries,
	edgeCategoryOf,
	toInsights,
	buildTetragonQueries,
	buildWafQueries,
	parseRuntimeFilters,
	parseRuntimeLimit,
	parseRuntimeWindow,
	runtimeEventsHref,
	runtimeTraceHref,
	stepFor,
	tetragonLogsHref,
	toSummary,
	toTetragonRow,
	toWafRow,
} from "@/lib/security/runtime-events/shared";

// SHIELD: runtime events — WAF span events and Tetragon policy matches as
// Detections sources: cheap, bound queries; only the reduced fields.

const NOW = new Date("2026-11-03T12:00:00.000Z");
const day = { start: new Date("2026-11-02T12:00:00.000Z"), end: NOW };

// What ClickHouse answers for an Edge request span's waf.blocked event.
const WAF_ROW = {
	time: "2026-11-03 11:58:01.123456789",
	trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
	span_id: "00f067aa0ba902b7",
	service: "shield360-edge",
	decision: "blocked",
	route: "checkout",
	app: "orders-api",
	request_id: "r-9f2",
	method: "POST",
	server_address: "shop.example.com",
	status_code: "403",
	rules: "942100,942190",
	attacks: "sqli",
	mode: "block",
	blocking_rule: "949110",
	host: "edge-0",
	namespace: "shop",
	pod: "edge-7c9d",
};

// A process_kprobe match of the sensitive-files policy, as the overlay stores it.
const TETRAGON_ROW = {
	time: "2026-11-03 11:57:00.000000000",
	event: "process_kprobe",
	policy: "shield360-sensitive-files",
	hook: "security_file_permission",
	action: "Post",
	binary: "/usr/bin/cat",
	parent_binary: "/bin/sh",
	pid: "4242",
	uid: "0",
	file_path: "/etc/shadow",
	namespace: "shop",
	pod: "orders-6d5",
	container: "orders",
	image: "ghcr.io/acme/orders:1.4",
	workload: "orders",
	node: "ip-10-0-1-7",
};

describe("parsing", () => {
	it("defaults to the last day and refuses malformed or over-30-day windows", () => {
		expect(parseRuntimeWindow(new URLSearchParams(), NOW)).toEqual({ start: new Date(NOW.getTime() - 86_400_000), end: NOW });
		expect(parseRuntimeWindow(new URLSearchParams({ start: "nope" }), NOW)).toBeNull();
		expect(parseRuntimeWindow(new URLSearchParams({ start: "2026-11-03T13:00:00Z", end: "2026-11-03T12:00:00Z" }), NOW)).toBeNull();
		expect(parseRuntimeWindow(new URLSearchParams({ start: "2026-09-01T00:00:00Z", end: "2026-11-03T00:00:00Z" }), NOW)).toBeNull();
	});

	it("keeps only well-formed filters", () => {
		const f = parseRuntimeFilters(new URLSearchParams({ decision: "blocked", attack: "sqli'--", route: "checkout", pod: "a\u0000b", action: "Sigkill", policy: "x".repeat(201) }));
		expect(f).toMatchObject({ decision: "blocked", route: "checkout", action: "Sigkill" });
		expect(f.attack).toBeUndefined();
		expect(f.pod).toBeUndefined();
		expect(f.policy).toBeUndefined();
		expect(parseRuntimeFilters(new URLSearchParams({ decision: "allowed" })).decision).toBeUndefined();
	});

	it("bounds the limit", () => {
		expect(parseRuntimeLimit(null)).toBe(100);
		expect(parseRuntimeLimit("9999")).toBe(500);
		expect(parseRuntimeLimit("-3")).toBe(100);
	});

	it("picks about 48 buckets", () => {
		expect(stepFor(day)).toBe(1800);
		expect(stepFor({ start: new Date(NOW.getTime() - 30 * 86_400_000), end: NOW })).toBe(86_400);
	});
});

describe("queries", () => {
	it("Edge: every Edge event on the request span, filters bound, the window first", () => {
		const q = buildWafQueries("db_a.otel_traces", day, { decision: "blocked", attack: "sqli", route: "check'out" }, 50);
		expect(q.list.sql).toContain("FROM db_a.otel_traces ARRAY JOIN Events.Timestamp AS ev_ts, Events.Name AS ev_name, Events.Attributes AS ev_attrs");
		expect(q.list.sql).toContain("Timestamp >= toDateTime64({start:UInt64}, 9)");
		expect(q.list.sql).toContain("has(Events.Name, 'shield360.edge.event')");
		expect(q.list.sql).toContain("ev_attrs['shield360.edge.rule'] IN {rules:Array(String)}");
		expect(q.list.params.rules).toEqual(EDGE_RULES);
		expect(q.list.sql).toContain("LIMIT 50");
		expect(q.list.sql).not.toContain("check'out");
		expect(q.list.params).toMatchObject({ decision: "blocked", attack: "sqli", route: "check'out" });
		expect(q.series.params.step).toBe(1800);
		expect(q.top.sql).toContain("splitByChar(',', ev_attrs['shield360.edge.waf.attacks'])");
		// Never a request value: no URL, body or matched data is selected.
		expect(q.list.sql).not.toMatch(/url\.|http\.request\.body|matched_data/);
	});

	it("Tetragon: policy matches only (no process starts), filters bound", () => {
		const q = buildTetragonQueries("otel_logs", day, { policy: "shield360-sensitive-files", namespace: "shop", binary: "cat" }, 100);
		expect(q.list.sql).toContain("ResourceAttributes['log.source'] = 'tetragon'");
		expect(q.list.sql).toContain("LogAttributes['tetragon.event'] IN {events:Array(String)}");
		expect(q.list.params.events).toEqual(["process_kprobe", "process_tracepoint", "process_lsm", "process_uprobe"]);
		expect(q.list.params).toMatchObject({ policy: "shield360-sensitive-files", namespace: "shop", binary: "cat" });
		// Command lines stay in Logs.
		expect(q.list.sql).not.toContain("process.command_args");
		expect(q.summary.sql).toContain("GROUP BY key");
	});
});

describe("rows", () => {
	it("WAF rows carry rules, categories, decision, route, host and pod", () => {
		expect(toWafRow(WAF_ROW)).toMatchObject({
			decision: "blocked",
			ruleIds: ["942100", "942190"],
			attacks: ["sqli"],
			statusCode: 403,
			blockingRule: "949110",
			namespace: "shop",
			pod: "edge-7c9d",
		});
		expect(toWafRow({ ...WAF_ROW, decision: "odd", blocking_rule: "0", rules: "" })).toMatchObject({ decision: "monitored", blockingRule: "", ruleIds: [] });
	});

	it("Tetragon rows carry the policy, action, process, file and workload", () => {
		expect(toTetragonRow(TETRAGON_ROW)).toMatchObject({ policy: "shield360-sensitive-files", action: "Post", binary: "/usr/bin/cat", filePath: "/etc/shadow", workload: "orders", node: "ip-10-0-1-7" });
		expect(toTetragonRow({ ...TETRAGON_ROW, action: "" }).action).toBe("Post");
	});

	it("summaries total their keys and drop empty top values", () => {
		expect(toSummary([{ key: "blocked", count: "3" }, { key: "monitored", count: 2 }], [{ value: "sqli", count: 4 }, { value: "", count: 1 }])).toEqual({
			total: 5,
			byKey: [
				{ key: "blocked", count: 3 },
				{ key: "monitored", count: 2 },
			],
			top: [{ value: "sqli", count: 4 }],
		});
	});
});

describe("links", () => {
	it("a WAF event opens its trace; one without a span has none", () => {
		expect(runtimeTraceHref(toWafRow(WAF_ROW))).toBe("/telemetry/traces/00f067aa0ba902b7?traceId=4bf92f3577b34da6a3ce929d0e0e4736&from=%2Fdetections%2Fruntime");
		expect(runtimeTraceHref({ traceId: "", spanId: "" })).toBeNull();
	});

	it("a Tetragon event opens Logs on Source Tetragon around it, searched for its pod", () => {
		const href = new URL(tetragonLogsHref(toTetragonRow(TETRAGON_ROW)), "http://x");
		expect(href.pathname).toBe("/logs");
		expect(Object.fromEntries(href.searchParams)).toMatchObject({ sources: "tetragon", tr: "CUSTOM", q: "orders-6d5", ts: "2026-11-03T11:42:00.000Z", te: "2026-11-03T12:12:00.000Z" });
	});

	it("the tab opens on a source with filters, leaving empty ones out", () => {
		expect(runtimeEventsHref("waf", { route: "checkout", decision: "" })).toBe("/detections/runtime?source=waf&route=checkout");
	});
});

describe("the Edge report", () => {
	it("filters by category, host, client, rule and path, all bound", () => {
		const f = parseRuntimeFilters(new URLSearchParams("category=decoy&host=app.demo.ai&client=203.0.113.0/24&rule=942100&path=/login&decision=monitored"));
		expect(f).toMatchObject({ category: "decoy", host: "app.demo.ai", client: "203.0.113.0/24", rule: "942100", path: "/login", decision: "monitored" });
		const bad = parseRuntimeFilters(new URLSearchParams("category=nope&client=x' OR 1=1&rule=12a&path=/a/b%27&host=a b"));
		expect(bad).toMatchObject({ category: undefined, client: undefined, rule: undefined, path: undefined, host: undefined });
		const q = buildWafQueries("t", day, f, 10);
		expect(q.list.params.rules).toEqual(["deception.hit", "deception.suspicious", "honeypot.hit", "honeypot.blocked"]);
		expect(q.list.params).toMatchObject({ host: "app.demo.ai", client: "203.0.113.0/24", ruleId: "942100", path: "/login" });
		expect(q.list.sql).not.toMatch(/203\.0\.113|942100|\/login|demo/);
	});

	it("reads routes, clients, rules, hosts, paths and what block mode would stop, over the list's filters", () => {
		const q = buildEdgeInsightQueries("db.otel_traces", day, { app: "shop" });
		for (const b of Object.values(q)) {
			expect(b.sql).toContain("FROM db.otel_traces ARRAY JOIN");
			expect(b.params).toMatchObject({ app: "shop", rules: EDGE_RULES });
		}
		expect(q.totals.sql).toContain("countIf(ev_attrs['shield360.edge.rule'] = 'waf.matched') AS would_block");
		expect(q.clients.sql).toContain("ev_attrs['shield360.edge.client.network']");
		// Never a request value.
		for (const b of Object.values(q)) expect(b.sql).not.toMatch(/url\.full|http\.request\.body|matched_data|user_agent\.original/);
	});

	it("folds Edge rules into categories and shapes the report", () => {
		expect(edgeCategoryOf("deception.suspicious")).toBe("decoy");
		expect(edgeCategoryOf("openapi.violation")).toBe("openapi");
		// SHIELD: AI app firewall — its own category, never filed under the WAF.
		expect(edgeCategoryOf("ai_app.injection")).toBe("ai_app");
		expect(edgeCategoryOf("ai_app.sensitive_data")).toBe("ai_app");
		const r = toInsights({
			byCategory: [{ value: "waf.matched", count: 4 }, { value: "waf.blocked", count: 2 }, { value: "deception.hit", count: 1 }],
			rules: [{ value: "942100", count: 3 }],
			routes: [{ route: "shop", app: "shop", count: 6, blocked: 2, monitored: 4 }],
			clients: [{ network: "203.0.113.0/24", kind: "scanner", count: 5, blocked: 2, rules: 3, last: "2026-11-03 11:00:00" }, { network: "", count: 1 }],
			hosts: [{ value: "app.shop", count: 6 }],
			paths: [{ value: "/login", count: 2 }, { value: "", count: 9 }],
			clientKinds: [{ value: "scanner", count: 5 }],
			totals: [{ would_block: "4", clients: "1", apps: "1" }],
		});
		expect(r.byCategory).toEqual([{ value: "waf", count: 6 }, { value: "decoy", count: 1 }]);
		expect(r.clients).toHaveLength(1);
		expect(r.paths).toEqual([{ value: "/login", count: 2 }]);
		expect(r).toMatchObject({ wouldBlock: 4, distinctClients: 1, distinctApps: 1 });
	});

	it("rows carry the report context, empty from older Edge versions", () => {
		const old = toWafRow({ edge_rule: "waf.matched" });
		expect(old).toMatchObject({ category: "waf", path: "", score: 0, targets: [], clientNetwork: "", allowlisted: false });
		const row = toWafRow({
			edge_rule: "ratelimit.exceeded",
			path: "/login",
			score: "15",
			threshold: "5",
			paranoia: "1",
			targets: "ARGS:id,REQUEST_HEADERS:user-agent",
			client_network: "198.51.100.0/24",
			client_kind: "tool",
			allowlisted: "true",
			ratelimit_rule: "login",
		});
		expect(row).toMatchObject({ category: "ratelimit", score: 15, threshold: 5, targets: ["ARGS:id", "REQUEST_HEADERS:user-agent"], allowlisted: true, rateLimitRule: "login" });
	});
});

describe("buildEdgeActorsQuery", () => {
	const window = { start: new Date("2026-11-06T14:00:00Z"), end: new Date("2026-11-06T15:35:00Z") };

	it("prefers the full address, binds what it is given and reads a bounded list", () => {
		const { sql, params } = buildEdgeActorsQuery("otel_traces", window, { app: "base316'; DROP TABLE x", category: "decoy" });
		expect(sql).toContain("if(ev_attrs['shield360.edge.client.ip'] != '', ev_attrs['shield360.edge.client.ip'], ev_attrs['shield360.edge.client.network']) AS address");
		expect(sql).toContain("= {app:String}");
		expect(sql).not.toContain("DROP TABLE");
		expect(params.app).toBe("base316'; DROP TABLE x");
		expect(params.rules).toEqual(EDGE_RULES_OF.decoy);
		expect(sql).toMatch(/LIMIT 10$/);
	});

	it("reads a row", () => {
		expect(toEdgeActor({ address: "203.0.113.7", kind: "scanner", events: "21", last: "2026-11-06 15:29:00" })).toEqual({ address: "203.0.113.7", kind: "scanner", events: 21, lastSeen: "2026-11-06 15:29:00" });
	});
});
