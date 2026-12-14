/**
 * @jest-environment jsdom
 *
 * SHIELD: Security command center — "Is anything malicious?" drills down.
 * Each element opens its side panel with its own read: a tactic bar and an
 * attack chip the events behind them by client, a severity chip its open
 * detections (each opening the detection), a detection its detail. The
 * actions go to their guarded routes: Block / Challenge to the command
 * center's action route, Open case / Build attack story to the cases routes,
 * Acknowledge / Mark false positive to the analyst's findings route. Every
 * trigger is a native button (Enter and Space open it); Esc closes the panel
 * and focus goes back to the trigger.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));
jest.mock("@/store", () => ({ useRootStore: () => ({ id: "p1" }) }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("@/selectors/database-config", () => ({ getDatabaseConfigList: "configs" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/components/(playground)/demo/demo-read-only", () => ({ useDemoReadOnly: () => false, __esModule: true, default: ({ children }: { children: unknown }) => children }));

import SecurityCommandCenter from "@/components/(playground)/security/command-center/security-command-center";
import { composeSnapshot, type LiveRaw, type SccAccess, type TrafficRaw } from "@/lib/platform/security-command/read";
import type { SccAttackDetail, SccDetectionList, SccFindingDetail } from "@/lib/platform/security-command/detail-shared";

const m = getMessage();
const NOW = new Date();
const ALL: SccAccess = { rules: true, act: true, cases: true, casesManage: true, analyst: true, aiSecurity: true, clientIps: false };
const iso = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const traffic: TrafficRaw = {
	stepSeconds: 300,
	start: iso(3_600_000),
	end: NOW.toISOString(),
	clients: [],
	series: [],
	attacks: [],
	routes: [],
	categories: [{ value: "deception.hit", count: 2 }],
	kinds: [],
	raspAttacks: [{ app: "base316", attack: "deception", events: 1, blocked: 1, monitored: 0 }],
	raspRecent: [],
	raspRoutes: [],
	raspSeries: [],
	guard: [],
	ai: [],
};
const live: LiveRaw = {
	recent: [],
	pending: [],
	active: [],
	activeCount: 0,
	settings: { aiAutoBlock: false, aiThreshold: 0.9, aiActions: ["block"], updatedAt: null },
	denyListed: 0,
	setup: { edgeInstances: 1, raspApps: 1, rules: 1, wafConfigured: true },
	cases: { latest: [], byStatus: {}, bySeverity: {} },
	analyst: { critical: 933, warning: 1851, info: 36, latest: [{ id: "f1", title: "Investigation: Deception (decoy paths) blocked in base316", severity: "critical", kind: "investigation", createdAt: iso(60_000) }], shadowAi: 0 },
};
const snapshot = composeSnapshot({ window: "1h", now: NOW, traffic, live, access: ALL, cachedSeconds: 15 });

const attackDetail = (over: Partial<SccAttackDetail> = {}): SccAttackDetail => ({
	kind: "tactic",
	tactic: "TA0043",
	attack: null,
	window: "1h",
	from: iso(3_600_000),
	to: NOW.toISOString(),
	page: 0,
	hasMore: false,
	groups: [
		{
			client: "198.51.100.0/24",
			masked: true,
			kind: "scanner",
			events: 2,
			blocked: 1,
			challenged: 0,
			allowed: 1,
			apps: ["base316"],
			routes: ["/.env"],
			rules: ["deception.hit"],
			first: iso(600_000),
			last: iso(60_000),
			active: null,
			rows: [{ app: "base316", route: "/.env", rule: "deception.hit", ruleIds: [], decision: "blocked", events: 1, last: iso(60_000) }],
		},
	],
	rasp: [{ app: "base316", events: 1, blocked: 1, allowed: 0, first: iso(600_000), last: iso(60_000), rows: [{ attack: "deception", route: "/admin", rule: "decoy", decision: "blocked", events: 1, last: iso(60_000) }] }],
	failed: { edge: false, rasp: false },
	can: { act: true, cases: true, clientIps: false },
	...over,
});
const list: SccDetectionList = {
	severity: "critical",
	total: 933,
	rows: [{ id: "f2", title: "Investigation: Sensitive data passed a guard: cost_pattern", kind: "investigation", severity: "critical", status: "new", app: "ispector", rule: "cost_pattern", first: iso(600_000), last: iso(60_000), count: 2, createdAt: iso(60_000) }],
	nextCursor: null,
};
const finding = (id: string, over: Partial<SccFindingDetail> = {}): SccFindingDetail => ({
	finding: { id, title: "Investigation: Deception (decoy paths) blocked in base316", summary: "A scanner probed decoy paths.", kind: "investigation", severity: "critical", confidence: "high", status: "new", feedback: null, createdAt: iso(60_000), investigated: true },
	alert: { id: "a1", kind: "rasp.attack", app: "base316", route: "/.env", attack: "deception", rule: "decoy", decision: "blocked", firstSeen: iso(600_000), lastSeen: iso(60_000), attempts: 2 },
	tactic: { id: "TA0043", name: "Reconnaissance" },
	subjects: [],
	sources: [{ client: "198.51.100.0/24", masked: true, kind: "scanner", events: 2, last: iso(60_000), active: null }],
	timeline: [{ at: iso(300_000), blocked: 2, allowed: 0 }],
	evidence: [{ source: "rasp", at: iso(60_000), app: "base316", route: "/.env", method: "GET", rule: "decoy", attack: "deception", sink: "", decision: "blocked", events: 2 }],
	from: iso(3_600_000),
	to: NOW.toISOString(),
	relatedCase: { id: "case_1", title: "Decoy probes", status: "investigating", severity: "high" },
	failed: false,
	can: { triage: true, act: true, cases: true, investigate: false, clientIps: false },
	...over,
});

let calls: { url: string; method: string; body: unknown }[] = [];
let details: Record<string, unknown> = {};
beforeEach(() => {
	calls = [];
	details = {};
	mockPush.mockClear();
	global.fetch = jest.fn(async (input: string, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
		const ok = (data: unknown, status = 200) => ({ ok: true, status, json: async () => ({ data }) });
		if (url.includes("/detail?")) {
			const q = new URL(url, "https://x").searchParams;
			const key = q.get("kind") === "finding" ? `finding:${q.get("id")}` : q.get("kind")!;
			return ok(details[key]);
		}
		if (url.includes("/cost")) return ok({ empty: true, totalUsd: 0, apps: [], unpriced: [] });
		if (url.endsWith("/command-center/actions")) return ok({ id: "x", outcome: "blocked", existing: false }, 201);
		if (url.endsWith("/command-center/cases")) return ok({ caseId: "case_9", existing: false, story: true, storyError: null }, 201);
		if (url.endsWith("/api/cases")) return ok({ cases: [{ id: "case_new" }] }, 201);
		if (url.includes("/attack-story")) return ok({}, 202);
		if (url.includes("/api/analyst/findings/")) return ok({ finding: {} });
		return ok(snapshot);
	}) as unknown as typeof fetch;
});

async function page() {
	render(<SecurityCommandCenter />);
	await screen.findByText(m.SCC_Q_MALICIOUS);
}
const detailCalls = () => calls.filter((c) => c.url.includes("/detail?")).map((c) => new URL(c.url, "https://x").searchParams);

it("a tactic bar opens its events by client, with MITRE, and Block and Build attack story go to their guarded routes", async () => {
	details.tactic = attackDetail();
	await page();
	const bar = screen.getByRole("button", { name: /Reconnaissance \(TA0043\)/ });
	expect(bar.tagName).toBe("BUTTON");
	await act(async () => {
		fireEvent.click(bar);
	});
	const panel = await screen.findByRole("dialog");
	await within(panel).findByText("198.51.100.0/24");
	const q = detailCalls()[0];
	expect(Object.fromEntries(q)).toEqual({ kind: "tactic", tactic: "TA0043", window: "1h", page: "0" });
	expect(within(panel).getByText(m.SCC_TACTIC_DESCRIPTIONS.TA0043)).toBeTruthy();
	expect(within(panel).getByRole("link", { name: /TA0043 on MITRE ATT&CK/ }).getAttribute("href")).toBe("https://attack.mitre.org/tactics/TA0043/");
	expect(within(panel).getByText(m.SCC_DETAIL_IN_APPS)).toBeTruthy();

	await act(async () => {
		fireEvent.click(within(panel).getByRole("button", { name: m.SCC_BLOCK }));
	});
	await waitFor(() => expect(calls.some((c) => c.url.endsWith("/command-center/actions"))).toBe(true));
	expect(calls.find((c) => c.url.endsWith("/command-center/actions"))!.body).toEqual({ op: "block", target: "198.51.100.0/24", ttlMinutes: 60 });

	await act(async () => {
		fireEvent.click(within(panel).getByRole("button", { name: m.SCC_BUILD_STORY }));
	});
	await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/security/investigate?case=case_9"));
	expect(calls.find((c) => c.url.endsWith("/command-center/cases"))!.body).toEqual({ client: "198.51.100.0/24", story: true });
});

it("an attack chip opens the same panel for that attack", async () => {
	details.attack = attackDetail({ kind: "attack", attack: "deception" });
	await page();
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: m.SCC_DETAIL_OPEN_ATTACK("deception", 1) }));
	});
	const panel = await screen.findByRole("dialog");
	expect(within(panel).getByText(m.SCC_DETAIL_ATTACK_TITLE("deception"))).toBeTruthy();
	expect(Object.fromEntries(detailCalls()[0])).toEqual({ kind: "attack", attack: "deception", window: "1h", page: "0" });
});

it("a severity chip lists its open detections; a row opens the detection, and Back returns to the list", async () => {
	details.severity = list;
	details["finding:f2"] = finding("f2", { relatedCase: null });
	await page();
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: m.SCC_DETAIL_OPEN_SEVERITY(m.SCC_SEVERITY_LABELS.critical, 933) }));
	});
	const panel = await screen.findByRole("dialog");
	expect(Object.fromEntries(detailCalls()[0])).toEqual({ kind: "severity", severity: "critical" });
	const row = await within(panel).findByRole("button", { name: /Sensitive data passed a guard: cost_pattern/ });
	expect(within(row).getByText(m.SCC_DETAIL_ATTEMPTS(2))).toBeTruthy();
	expect(within(row).getByText(/ispector/)).toBeTruthy();
	await act(async () => {
		fireEvent.click(row);
	});
	await within(panel).findByText(m.SCC_DETAIL_AI_SUMMARY);
	expect(detailCalls()[1].get("id")).toBe("f2");

	// No case yet: Open case opens one with the detection as evidence.
	await act(async () => {
		fireEvent.click(within(panel).getByRole("button", { name: m.SCC_OPEN_CASE }));
	});
	await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/cases?case=case_new"));
	expect(calls.find((c) => c.url.endsWith("/api/cases"))!.body).toEqual({ evidence: [{ kind: "story", ref: "f2" }] });

	await act(async () => {
		fireEvent.click(within(panel).getByRole("button", { name: m.SCC_DETAIL_BACK }));
	});
	expect(await within(panel).findByText(m.SCC_DETAIL_SEVERITY_TITLE(m.SCC_SEVERITY_LABELS.critical))).toBeTruthy();
});

it("a detection opens its detail; triage and the attack story go through the existing routes", async () => {
	details["finding:f1"] = finding("f1");
	await page();
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: /Deception \(decoy paths\) blocked in base316/ }));
	});
	const panel = await screen.findByRole("dialog");
	await within(panel).findByText("A scanner probed decoy paths.");
	expect(within(panel).getByRole("link", { name: /Reconnaissance \(TA0043\)/ }).getAttribute("href")).toBe("https://attack.mitre.org/tactics/TA0043/");
	expect(within(panel).getByRole("link", { name: m.SCC_DETAIL_CASE_LINK("Decoy probes", "High") }).getAttribute("href")).toBe("/cases?case=case_1");
	expect(within(panel).getByText(m.SCC_DETAIL_EVIDENCE_NOTE)).toBeTruthy();

	await act(async () => {
		fireEvent.click(within(panel).getByRole("button", { name: m.SCC_DETAIL_ACKNOWLEDGE }));
	});
	await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
	expect(calls.find((c) => c.method === "PATCH")).toMatchObject({ url: "/api/analyst/findings/f1", body: { status: "acknowledged" } });

	await act(async () => {
		fireEvent.click(within(panel).getByRole("button", { name: m.SCC_DETAIL_FALSE_POSITIVE }));
	});
	await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(2));
	expect(calls.filter((c) => c.method === "PATCH")[1].body).toEqual({ status: "dismissed", feedback: "noise" });

	// A related case: the story is built on it, inside Security.
	await act(async () => {
		fireEvent.click(within(panel).getAllByRole("button", { name: m.SCC_BUILD_STORY })[0]);
	});
	await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/security/investigate?case=case_1"));
	expect(calls.some((c) => c.url === "/api/cases/case_1/attack-story" && c.method === "POST")).toBe(true);
	expect(calls.some((c) => c.url.endsWith("/api/cases"))).toBe(false);
});

it("hides the actions the caller may not take", async () => {
	details["finding:f1"] = finding("f1", { can: { triage: false, act: false, cases: false, investigate: false, clientIps: false } });
	await page();
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: /Deception \(decoy paths\) blocked in base316/ }));
	});
	const panel = await screen.findByRole("dialog");
	await within(panel).findByText("A scanner probed decoy paths.");
	for (const name of [m.SCC_DETAIL_ACKNOWLEDGE, m.SCC_DETAIL_FALSE_POSITIVE, m.SCC_BUILD_STORY, m.SCC_BLOCK, m.SCC_CHALLENGE]) expect(within(panel).queryByRole("button", { name })).toBeNull();
});

it("Esc closes the panel and focus returns to the trigger", async () => {
	details.tactic = attackDetail();
	await page();
	const bar = screen.getByRole("button", { name: /Reconnaissance \(TA0043\)/ });
	bar.focus();
	await act(async () => {
		fireEvent.click(bar);
	});
	const panel = await screen.findByRole("dialog");
	await within(panel).findByText("198.51.100.0/24");
	await act(async () => {
		fireEvent.keyDown(panel, { key: "Escape" });
	});
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(document.activeElement).toBe(bar);
});
