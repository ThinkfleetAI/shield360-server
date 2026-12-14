/**
 * @jest-environment node
 *
 * SHIELD: investigation template — the per-source builders fill every
 * section from the record's own metadata, and every link they produce (next
 * steps, harden, entities, timeline, evidence) opens a page that exists in
 * the app: a next step never points at an action Shield360 does not have.
 */
import { existsSync, readdirSync } from "fs";
import { join } from "path";
import type { AlertView } from "@/lib/alerts/shared";
import type { IncidentDetailView } from "@/lib/incidents/shared";
import type { CaseDetail } from "@/lib/platform/cases/types";
import type { AttackStoryView } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import type { SecurityEventReplay } from "@/lib/security/event-replay/shared";
import type { FindingRow } from "@/lib/managed/findings";
import type { ActionRow } from "@/lib/managed/actions";
import { blockAddressRule, isBlockableAddress } from "@/lib/investigation/actions";
import { buildAlertInvestigation } from "@/lib/investigation/builders/alert";
import { buildCaseInvestigation } from "@/lib/investigation/builders/case";
import { buildDetectionInvestigation, detectionRecordId } from "@/lib/investigation/builders/detection";
import { buildIncidentInvestigation } from "@/lib/investigation/builders/incident";
import { buildManagedFindingInvestigation } from "@/lib/investigation/builders/managed-finding";
import type { BuiltInvestigation } from "@/lib/investigation/builders/alert";
import { decodeDraftRule, draftRuleHref, DRAFT_RULE_PARAM } from "@/lib/security/waf-tuning/draft";

const APP = join(__dirname, "../../../app/(playground)");

/** Whether a path names a page: each segment a folder, or a dynamic [param] folder where none matches. */
function pageExists(href: string): boolean {
	const path = href.split("?")[0].split("#")[0];
	let dir = APP;
	for (const segment of path.split("/").filter(Boolean)) {
		const exact = join(dir, decodeURIComponent(segment));
		if (existsSync(exact)) {
			dir = exact;
			continue;
		}
		const dynamic = readdirSync(dir).find((name) => /^\[[^.\]]+\]$/.test(name));
		if (!dynamic) return false;
		dir = join(dir, dynamic);
	}
	return existsSync(join(dir, "page.tsx"));
}

function linksOf(built: BuiltInvestigation): string[] {
	const t = built.template;
	return [
		...t.next.expected.map((s) => s.href),
		...t.next.notExpected.map((s) => s.href),
		...t.harden.items.map((h) => h.href),
		...t.where.entities.map((e) => e.href),
		t.how.ruleHref,
		...built.timeline.map((e) => e.href),
		...built.evidence.rows.map((r) => r.href),
		...built.facts.map((f) => f.href),
		built.listHref,
	].filter((h): h is string => !!h);
}

function expectRealLinks(built: BuiltInvestigation) {
	const links = linksOf(built);
	expect(links.length).toBeGreaterThan(0);
	for (const href of links) {
		expect(href.startsWith("/")).toBe(true);
		expect([href, pageExists(href)]).toEqual([href, true]);
	}
}

const EVENT_ID = "0123456789abcdef0123456789abcdef";

const alert = (over: Partial<AlertView> = {}): AlertView => ({
	id: "alert1",
	kind: "detection.match",
	severity: "critical",
	status: "firing",
	title: "Detection matched",
	body: "Too many denied requests",
	link: "/security/rules?tab=detection",
	ruleId: null,
	projectId: "p1",
	occurrences: 3,
	value: 40,
	attributes: { ruleId: "rule1", subjectType: "ip", subject: "203.0.113.7", app: "shop", threshold: 20, signal: "denied", windowMinutes: 5 },
	firedAt: "2026-12-01T00:00:00.000Z",
	lastSeenAt: "2026-12-01T00:10:00.000Z",
	resolvedAt: null,
	acknowledgedAt: null,
	acknowledgedByEmail: null,
	deliveries: { sent: 1, pending: 0, failed: 0 },
	...over,
});

describe("alerts", () => {
	it("fills the sections from the alert and offers real containment for the address", () => {
		const built = buildAlertInvestigation({ alert: alert(), kind: { description: "A detection rule matched", source: "event" }, deliveries: [{ id: "d1", channelName: "SOC", channelType: "slack", action: "fire", status: "sent", at: "2026-12-01T00:00:05.000Z" }], audit: [] });
		const t = built.template;
		expect(t.what.text).toContain("Detection matched");
		expect(t.where.entities).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "ip", value: "203.0.113.7" }), expect.objectContaining({ kind: "app", value: "shop" })]));
		expect(t.when).toEqual({ firstSeen: "2026-12-01T00:00:00.000Z", lastSeen: "2026-12-01T00:10:00.000Z" });
		expect(t.why.severity).toBe("critical");
		expect(t.how).toEqual(expect.objectContaining({ layer: "detection_rule", ruleId: "rule1", ruleHref: "/rule-engine/detections/rule1" }));
		expect(t.next.expected.map((s) => s.key)).toEqual(expect.arrayContaining(["silence_alert", "tune_detection_rule", "maintenance_window"]));
		expect(t.next.notExpected.map((s) => s.key)).toEqual(expect.arrayContaining(["block_ip", "block_rule", "investigate_actor", "open_source"]));
		expect(t.next.notExpected.find((s) => s.key === "block_ip")?.inline).toEqual({ kind: "block_address", address: "203.0.113.7" });
		expect(built.timeline.map((e) => e.id)).toEqual(["alert:repeat", "delivery:d1", "alert:fired"]);
		expect(built.evidence.rows[0].values["attr.subject"]).toBe("203.0.113.7");
		expectRealLinks(built);
	});

	it("links a RASP alert's evidence to the security event and offers to protect the CVE", () => {
		const built = buildAlertInvestigation({
			alert: alert({ kind: "rasp.attack", attributes: { app: "shop", attack: "sqli", rule: "sqli.default", decision: "monitored", route: "/users/:id", cve: "CVE-2024-1234", eventId: EVENT_ID } }),
			kind: { description: "Runtime protection saw an attack", source: "event" },
			deliveries: [],
			audit: [],
		});
		expect(built.template.how.layer).toBe("rasp");
		expect(built.template.next.notExpected.map((s) => s.key)).toEqual(expect.arrayContaining(["block_rule", "protect_cve"]));
		expect(built.evidence.rows[0].href).toContain(`/detections/event/${EVENT_ID}`);
		expectRealLinks(built);
	});

	it("never offers to block what is not an address", () => {
		const built = buildAlertInvestigation({ alert: alert({ attributes: { subjectType: "ip", subject: "client" } }), kind: null, deliveries: [], audit: [] });
		expect(built.template.next.notExpected.map((s) => s.key)).not.toContain("block_ip");
	});
});

describe("block rule drafts", () => {
	it("are rules the rules engine's own parser accepts", () => {
		for (const address of ["203.0.113.7", "2001:db8::1", "198.51.100.0/24"]) {
			const href = `/security/rules?${DRAFT_RULE_PARAM}=x`;
			expect(pageExists(href)).toBe(true);
			const link = new URL(draftRuleHref(blockAddressRule(address, "shop")), "https://x");
			const rule = decodeDraftRule(link.searchParams.get(DRAFT_RULE_PARAM));
			expect(rule).not.toBeNull();
			expect(rule?.action.type).toBe("block");
			expect(rule?.source.kind).toBe("cidr");
		}
	});

	it.each(["203.0.113.7", "10.0.0.0/8", "2001:db8::1"])("treats %s as blockable", (v) => expect(isBlockableAddress(v)).toBe(true));
	it.each(["client", "Person 3f9a1c", "999.1.1.1", "", "example.com"])("does not treat %s as blockable", (v) => expect(isBlockableAddress(v)).toBe(false));
});

describe("incidents", () => {
	it("groups its alerts' entities and links each alert", () => {
		const incident = {
			id: "inc1",
			title: "Checkout errors",
			service: "shop",
			severity: "critical",
			status: "triggered",
			policyId: "pol1",
			policyName: "Default",
			escalationLevel: 1,
			nextEscalationAt: null,
			alertCount: 2,
			triggeredAt: "2026-12-01T00:00:00.000Z",
			lastAlertAt: "2026-12-01T00:05:00.000Z",
			acknowledgedAt: null,
			acknowledgedByEmail: null,
			resolvedAt: null,
			resolvedByEmail: null,
			autoResolved: false,
			timeline: [{ id: "e1", type: "triggered", actorType: "system", actorEmail: null, message: null, detail: { kind: "detection.match" }, createdAt: "2026-12-01T00:00:00.000Z" }],
			alerts: [{ id: "alert1", kind: "detection.match", severity: "critical", status: "firing", title: "A", firedAt: "2026-12-01T00:00:00.000Z", resolvedAt: null, link: null }],
			resolution: null,
			similar: [{ incidentId: "inc0", title: "Old", service: "shop", fixKind: "rollback", note: null, resolvedAt: "2026-11-01T00:00:00.000Z", durationMinutes: 10, matched: ["service"] }],
		} as IncidentDetailView;
		const built = buildIncidentInvestigation({ incident, attributes: { alert1: { subjectType: "ip", subject: "203.0.113.7" } }, audit: [] });
		expect(built.template.where.entities.map((e) => e.kind)).toEqual(expect.arrayContaining(["service", "ip"]));
		expect(built.template.next.notExpected.map((s) => s.key)).toEqual(expect.arrayContaining(["block_ip", "on_call", "open_related"]));
		expect(built.timeline[0].title).toContain("detection.match");
		expect(built.evidence.rows[0].href).toBe("/alerts/alert/alert1");
		expectRealLinks(built);
	});
});

describe("cases", () => {
	const detail = {
		id: "case00000000000000000000001",
		title: "Repeated SQL injection",
		description: "",
		severity: "high",
		status: "investigating",
		dismissReason: null,
		resolution: "",
		source: "detection",
		assigneeUserId: "u1",
		slaDueAt: "2026-12-03T00:00:00.000Z",
		breached: false,
		subjectType: "person",
		subjectAlias: "3f9a1c",
		riskScore: 70,
		detectionRuleId: "rule1",
		templateKey: null,
		findingId: null,
		evidenceCount: 2,
		createdByUserId: null,
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T01:00:00.000Z",
		closedAt: null,
		evidence: [
			{ id: "ev1", kind: "detection", ref: "alert1", occurredAt: "2026-11-30T23:00:00.000Z", facts: { rule: "rule1", count: 3 }, addedByUserId: null, createdAt: "2026-12-01T00:00:00.000Z" },
			{ id: "ev2", kind: "story", ref: "finding1", occurredAt: "2026-11-30T23:30:00.000Z", facts: { severity: "high" }, addedByUserId: "u1", createdAt: "2026-12-01T00:00:00.000Z" },
		],
		events: [
			{ id: "c1", action: "create", fromStatus: null, toStatus: "new", changed: [], body: "", actorUserId: null, at: "2026-12-01T00:00:00.000Z" },
			{ id: "c2", action: "assign", fromStatus: null, toStatus: null, changed: ["assigneeUserId"], body: "", actorUserId: "u2", at: "2026-12-01T00:10:00.000Z" },
			{ id: "c3", action: "comment", fromStatus: null, toStatus: null, changed: [], body: "Looking", actorUserId: "u1", at: "2026-12-01T00:20:00.000Z" },
		],
	} as unknown as CaseDetail;
	const story = {
		status: "done",
		reason: null,
		trigger: "manual",
		windowHours: 2,
		queuedAt: null,
		finishedAt: null,
		clientAddress: "203.0.113.7",
		canAct: true,
		canBuild: true,
		story: {
			version: 1,
			builtAt: "2026-12-01T00:00:00.000Z",
			window: { start: "2026-11-30T22:00:00.000Z", end: "2026-12-01T00:00:00.000Z" },
			client: { network: "203.0.113.0/24", kind: "scanner", country: "", byAddress: true, isSubject: false },
			summary: "",
			narratedBy: "records",
			steps: [
				{
					id: "s1",
					stage: "exploit",
					title: "Injection",
					narrative: "",
					at: "2026-11-30T23:00:00.000Z",
					evidence: [
						{ ref: `rasp:${EVENT_ID}`, kind: "rasp", at: "2026-11-30T23:00:00.000Z", label: "sqli" },
						{ ref: "request:aaaabbbbccccddddaaaabbbbccccdddd:1111222233334444", kind: "request", at: "2026-11-30T23:00:00.000Z", label: "GET /users" },
					],
					tactic: { id: "TA0001", name: "Initial Access" },
					technique: { id: "T1190", name: "Exploit Public-Facing Application" },
					confidence: "high",
					cost: { aiUsd: 0, aiTokens: 0, computeUsd: null, serverMs: 0 },
				},
			],
			path: { nodes: [{ id: "n1", kind: "service", label: "shop" }], edges: [] },
			totals: { aiUsd: 0, aiTokens: 0, computeUsd: null, serverMs: 0 },
			dropped: 0,
			truncated: false,
		},
	} as unknown as AttackStoryView;

	it("fills from the case, its evidence and its attack story, keeping the subject a pseudonym", () => {
		const built = buildCaseInvestigation({ case: detail, names: { u1: "Ana", u2: "Bo" }, story, audit: [] });
		const t = built.template;
		expect(t.where.entities.map((e) => e.value)).toEqual(expect.arrayContaining(["Person 3f9a1c", "203.0.113.7", "shop"]));
		expect(t.how.text).toContain("T1190");
		expect(t.how.ruleHref).toBe("/rule-engine/detections/rule1");
		expect(t.when.firstSeen).toBe("2026-11-30T22:00:00.000Z");
		expect(t.next.expected.map((s) => s.key)).toEqual(expect.arrayContaining(["dismiss_case", "tune_detection_rule"]));
		expect(t.next.notExpected.map((s) => s.key)).toEqual(expect.arrayContaining(["escalate_case", "block_ip", "investigate_case"]));
		expect(built.timeline.map((e) => e.category)).toEqual(["note", "assignment", "status"]);
		expect(built.timeline[1].actor).toEqual({ type: "person", name: "Bo" });
		expect(built.evidence.rows.map((r) => r.href)).toEqual(expect.arrayContaining(["/alerts/alert/alert1", "/analyst/findings?finding=finding1"]));
		expect(built.evidence.rows.some((r) => r.href?.startsWith("/telemetry/traces/1111222233334444"))).toBe(true);
		expectRealLinks(built);
	});

	it("offers nothing that changes a closed case", () => {
		const built = buildCaseInvestigation({ case: { ...detail, status: "resolved", closedAt: "2026-12-01T02:00:00.000Z" } as CaseDetail, names: {}, story: null, audit: [] });
		expect(built.template.next.expected.map((s) => s.key)).not.toContain("dismiss_case");
		expect(built.template.next.notExpected.map((s) => s.key)).not.toContain("escalate_case");
	});
});

describe("detection events", () => {
	const replay = {
		event: {
			source: "rasp",
			eventId: EVENT_ID,
			app: "shop",
			occurredAt: "2026-12-01T00:00:00.000Z",
			traceId: "aaaabbbbccccddddaaaabbbbccccdddd",
			rasp: { attack: "sqli", rule: "sqli.default", decision: "monitored", mode: "monitor", sink: "pg.query", source: "query", inputKey: "id", route: "/users/:id", method: "GET", framework: "", cve: "CVE-2024-1234", configVersion: "", language: "", target: "", count: 1, snippet: null },
			ai: null,
		},
		request: { link: "exact", traceId: "aaaabbbbccccddddaaaabbbbccccdddd", steps: [{ id: "s1", at: "2026-12-01T00:00:00.000Z", layer: "app", kind: "span", name: "GET /users/:id", traceId: "aaaabbbbccccddddaaaabbbbccccdddd", spanId: "1111222233334444" }] },
		session: { client: "203.0.113.7", by: "address", kind: "", start: "", end: "", requests: [{ at: "2026-12-01T00:00:01.000Z", traceId: "bbbb", method: "GET", route: "/", path: "/", host: "shop.example", status: 200, durationMs: 5, answered: false, rules: [], decisions: [], current: false }], truncated: false },
		hidden: [],
		clientIps: true,
		storesContent: false,
		partial: false,
		logs: { state: "ok", lines: [{ at: "2026-12-01T00:00:00.500Z", service: "shop", severity: "ERROR", body: "query failed", spanId: "1111222233334444" }], truncated: false },
	} as unknown as SecurityEventReplay;

	it("fills from the replay and links every step to its trace or logs", () => {
		const built = buildDetectionInvestigation(replay);
		expect(detectionRecordId(replay)).toBe(`rasp:${EVENT_ID}`);
		expect(built.template.how.layer).toBe("rasp");
		expect(built.template.why.text).toContain("CVE-2024-1234");
		expect(built.template.next.expected.map((s) => s.key)).toEqual(["tune_rasp"]);
		expect(built.template.next.notExpected.map((s) => s.key)).toEqual(expect.arrayContaining(["block_ip", "block_rule", "protect_cve", "investigate_actor"]));
		expect(built.evidence.rows).toHaveLength(3);
		expect(built.evidence.rows.every((r) => !!r.href)).toBe(true);
		expectRealLinks(built);
	});

	it("never offers to block a client known only by its network", () => {
		const built = buildDetectionInvestigation({ ...replay, clientIps: false, session: { ...(replay.session as object), by: "network", client: "203.0.113.0/24" } } as SecurityEventReplay);
		expect(built.template.next.notExpected.map((s) => s.key)).not.toContain("block_ip");
	});
});

describe("managed findings", () => {
	const finding = {
		id: "f1",
		providerKey: "acme",
		providerName: "Acme SOC",
		authorName: "Sam",
		severity: "high",
		category: "agents",
		title: "Agent reached payroll",
		summary: "The agent read payroll records.",
		recommendation: "Remove its payroll grant.",
		databaseConfigId: null,
		refs: { alerts: ["alert1"], cases: ["case00000000000000000000001"], analystFindings: ["af1"] },
		status: "open",
		statusNote: null,
		statusChangedAt: null,
		createdAt: "2026-12-01T00:00:00.000Z",
		targetMinutes: 60,
		targetBusinessHours: false,
		dueAt: "2026-12-01T01:00:00.000Z",
		firstResponseAt: "2026-12-01T00:30:00.000Z",
		responseNote: "Looking",
		resolvedAt: null,
		due: { kind: "responded", minutes: 30, met: true },
	} as FindingRow;
	const action = { id: "act1", findingId: "f1", source: "request", status: "pending", what: "block 203.0.113.7", reason: "Seen scanning", requestedByName: "Sam", providerName: "Acme SOC", createdAt: "2026-12-01T00:31:00.000Z", decidedAt: null, executedAt: null, undoneAt: null, decisionNote: null } as unknown as ActionRow;

	it("shows the customer what the provider reported and asks them to approve pending actions", () => {
		const built = buildManagedFindingInvestigation({ finding, actions: [action], audit: [] });
		expect(built.template.how.layer).toBe("provider");
		expect(built.template.harden.items[0].text).toBe("Remove its payroll grant.");
		expect(built.template.next.notExpected[0]).toEqual(expect.objectContaining({ key: "approve_action", href: "/alerts/findings?action=act1" }));
		expect(built.timeline.map((e) => e.actor.type)).toEqual(["provider", "provider", "provider"]);
		expect(built.evidence.rows.map((r) => r.id)).toEqual(["alert:alert1", "case:case00000000000000000000001", "analyst:af1", "action:act1"]);
		expectRealLinks(built);
	});
});
