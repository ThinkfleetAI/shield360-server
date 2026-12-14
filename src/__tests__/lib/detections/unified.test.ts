import { toWafRow } from "@/lib/security/runtime-events/shared";
import * as en from "@/constants/messages/en";
import {
	DETECTION_SOURCES,
	filterDetections,
	fromAnalyst,
	fromRaspDecision,
	fromSandbox,
	fromTetragonEvent,
	fromViolation,
	fromWafEvent,
	fromVulnerability,
	sortDetections,
	statusCounts,
	type Detection,
} from "@/lib/detections/unified";
import type { FeedRow } from "@/lib/platform/compliance/violations-feed";
import type { RaspQueueItem } from "@/lib/security/rasp/queue";
import type { RaspVulnerability } from "@/lib/security/rasp/vulnerability-types";

// SHIELD: All detections — each source in one shape, and the list's filters.

const finding = (over = {}) => ({ id: "f1", kind: "investigation", title: "Odd export", summary: "Many rows left", severity: "critical", confidence: "high", status: "new", createdAt: "2026-10-30T10:00:00.000Z", ...over });

const queueItem = (over: Partial<RaspQueueItem> = {}): RaspQueueItem =>
	({
		key: "k1",
		app: "orders",
		attack: "sql_injection",
		rule: "sqli.userinput",
		route: "/pay",
		events: 4,
		firstSeen: "2026-10-29T10:00:00.000Z",
		lastSeen: "2026-10-30T09:00:00.000Z",
		methods: ["POST"],
		example: { eventId: "e1", sink: "pg.query", inputKey: "query.id", source: "request", language: "node", framework: "express", cve: "", snippet: null },
		allowList: null,
		canBlock: true,
		canPatch: true,
		decision: null,
		stillReported: false,
		...over,
	}) as RaspQueueItem;

const vuln = (over: Partial<RaspVulnerability> = {}): RaspVulnerability => ({
	fingerprint: "a".repeat(32),
	rule: "vuln.sql_concat",
	sink: "pg.query",
	inputKey: "query.email",
	route: "/orders/:id",
	method: "GET",
	position: "string",
	location: "src/orders.ts:42",
	language: "node",
	apps: ["orders"],
	environments: ["production"],
	firstSeen: "2026-10-28T00:00:00.000Z",
	lastSeen: "2026-10-30T08:00:00.000Z",
	count: 7,
	status: "open",
	note: "",
	statusUpdatedAt: null,
	seenSinceFixed: false,
	...over,
});

describe("each source as a detection", () => {
	it("WAF events: logged; let through is critical, blocked and unchecked are warnings; each leads to its trace", () => {
		const row = {
			...toWafRow({}),
			time: "2026-11-03 11:58:01.1",
			traceId: "t1",
			spanId: "s1",
			service: "shield360-edge",
			decision: "monitored" as const,
			route: "checkout",
			app: "orders",
			requestId: "r1",
			method: "POST",
			statusCode: 200,
			ruleIds: ["942100", "942190"],
			attacks: ["sqli", "xss"],
			mode: "monitor",
			namespace: "shop",
			pod: "edge-1",
		};
		const d = fromWafEvent(row, 0);
		expect(d).toMatchObject({ source: "waf", status: "logged", severity: "critical", app: "orders", title: "Let through: SQL injection, Cross-site scripting on checkout", summary: "2 rules matched on a POST request" });
		expect(d.related).toEqual([{ label: en.RUNTIME_OPEN_TRACE, href: "/telemetry/traces/s1?traceId=t1&from=%2Fdetections%2Fruntime" }]);
		expect(fromWafEvent({ ...row, decision: "blocked" }, 1).severity).toBe("warning");
		expect(fromWafEvent({ ...row, decision: "failed", ruleIds: [], attacks: [], traceId: "" }, 2)).toMatchObject({ severity: "warning", summary: en.RUNTIME_WAF_FAILED_SUMMARY, related: [] });
	});

	it("Tetragon events: logged; privilege escalation is critical; each leads to its logs", () => {
		const row = { time: "2026-11-03 11:57:00.0", event: "process_kprobe", policy: "shield360-sensitive-files", hook: "security_file_permission", action: "Post", binary: "/usr/bin/cat", parentBinary: "/bin/sh", pid: "42", uid: "0", filePath: "/etc/shadow", namespace: "shop", pod: "orders-1", container: "orders", image: "", workload: "orders", node: "node-1" };
		const d = fromTetragonEvent(row, 0);
		expect(d).toMatchObject({ source: "tetragon", status: "logged", severity: "warning", app: "orders", title: "shield360-sensitive-files: /usr/bin/cat", summary: "Touched /etc/shadow" });
		expect(d.related?.[0].href).toContain("sources=tetragon");
		expect(fromTetragonEvent({ ...row, policy: "shield360-privilege-escalation" }, 1).severity).toBe("critical");
	});

	it("analyst findings: open while new or acknowledged, resolvable only by someone who may triage", () => {
		const open = fromAnalyst(finding(), true);
		expect([open.status, open.severity, open.action]).toEqual(["open", "critical", { kind: "resolve_analyst", id: "f1" }]);
		expect(open.link).toBe("/detections/analyst?finding=f1");
		expect(fromAnalyst(finding(), false).action).toBeNull();
		const done = fromAnalyst(finding({ status: "dismissed" }), true);
		expect([done.status, done.action]).toEqual(["resolved", null]);
	});

	it("RASP reports: open and critical until a decision is in force, again if still reported after it", () => {
		expect(fromRaspDecision(queueItem())).toMatchObject({ status: "open", severity: "critical", title: en.DETECTIONS_RASP_TITLE("SQL injection", "/pay") });
		const decision = { id: "d1" } as RaspQueueItem["decision"];
		expect(fromRaspDecision(queueItem({ decision }))).toMatchObject({ status: "resolved", severity: "info" });
		expect(fromRaspDecision(queueItem({ decision, stillReported: true }))).toMatchObject({ status: "open", severity: "critical" });
	});

	it("RASP reports open what can act on them: Edge's events, or the one group in the queue", () => {
		const app = fromRaspDecision(queueItem({ source: "app", key: "k 1" }));
		expect(app.link).toBe("/compliance/rasp-decisions?group=k%201");
		const edge = fromRaspDecision(queueItem({ source: "edge", app: "demo", attack: "deception", route: "/.aws/credentials" }));
		expect(edge.link).toContain("source=waf");
		expect(edge.link).toContain("app=demo");
		expect(edge.link).toContain("category=decoy");
		expect(edge.link).toContain("path=%2F.aws");
	});

	it("vulnerabilities: open, or seen again after a fix; fixable by someone who may manage policies", () => {
		expect(fromVulnerability(vuln(), true)).toMatchObject({ status: "open", severity: "warning", action: { kind: "fix_vulnerability", fingerprint: "a".repeat(32) } });
		expect(fromVulnerability(vuln({ status: "fixed" }), true)).toMatchObject({ status: "resolved", action: null });
		expect(fromVulnerability(vuln({ status: "fixed", seenSinceFixed: true }), false)).toMatchObject({ status: "open", severity: "critical", action: null });
	});

	it("policy violations: logged events that a case can carry as evidence", () => {
		const row = { id: "guard:e9", occurredAt: "2026-10-30T07:00:00.000Z", category: "sensitive_data", outcome: "blocked", severity: "warning", channel: "sdk", tool: "orders", agent: "", kinds: ["email"], policyName: "", summary: "j***@x.com" } as unknown as FeedRow;
		expect(fromViolation(row)).toMatchObject({ status: "logged", app: "orders", caseEvidence: { kind: "violation", ref: "guard:e9" } });
	});

	it("sandbox decisions: a denial is a warning, other decisions are information", () => {
		const row = { time: "2026-10-30T06:00:00.000Z", decision: "deny", destinationHost: "evil.example", executable: "", spanName: "", reason: "not allowed", sandboxId: "s1", sandboxName: "builder", agent: "", policyRule: "r1" } as never;
		expect(fromSandbox(row, 0)).toMatchObject({ severity: "warning", status: "logged", app: "builder" });
		expect(fromSandbox({ ...(row as object), decision: "allow" } as never, 1).severity).toBe("info");
	});
});

describe("the list", () => {
	const items: Detection[] = [
		fromAnalyst(finding({ id: "a", severity: "warning", createdAt: "2026-10-30T01:00:00.000Z" }), true),
		fromAnalyst(finding({ id: "b", status: "resolved" }), true),
		fromRaspDecision(queueItem()),
		fromSandbox({ time: "2026-10-30T12:00:00.000Z", decision: "allow", destinationHost: "api.example", reason: "", sandboxId: "s", sandboxName: "", agent: "", policyRule: "" } as never, 0),
	];
	const all = { sources: new Set(DETECTION_SOURCES), severity: "all" as const, query: "" };

	it("puts open work first, then by severity, then newest", () => {
		expect(sortDetections(items).map((d) => d.id)).toEqual(["rasp_decision:k1", "analyst:a", items[3].id, "analyst:b"]);
	});

	it("filters by status, source, severity and text, and counts each status view", () => {
		expect(filterDetections(items, { ...all, status: "open" }).map((d) => d.source)).toEqual(["analyst", "rasp_decision"]);
		expect(filterDetections(items, { ...all, status: "all", sources: new Set(["sandbox"] as const) })).toHaveLength(1);
		expect(filterDetections(items, { ...all, status: "all", severity: "critical" }).map((d) => d.id)).toEqual(["analyst:b", "rasp_decision:k1"]);
		expect(filterDetections(items, { ...all, status: "all", query: "PAY" }).map((d) => d.id)).toEqual(["rasp_decision:k1"]);
		expect(statusCounts(items, all)).toEqual({ open: 2, all: 4, resolved: 1, logged: 1 });
	});
});
