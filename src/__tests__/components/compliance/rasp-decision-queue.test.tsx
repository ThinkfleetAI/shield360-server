/**
 * @jest-environment jsdom
 *
 * SHIELD: Detections → RASP decisions: the open groups with their example,
 * a decision posted with the group's key, the Decided view with undo, a
 * read-only caller without decision buttons, and the loading, empty and
 * error states.
 */
let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({ useSearchParams: () => mockSearch }));
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => h || {} }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: (f: { timeLimit: unknown }) => ({ timeLimit: f.timeLimit }) }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import RaspDecisionQueue from "@/components/(playground)/compliance/rasp-decision-queue";
import getMessage from "@/constants/messages";
import { RUNTIME_EVENTS_PATH } from "@/lib/security/runtime-events/shared";
import type { RaspQueueDecisionView, RaspQueueItem, RaspQueueResponse } from "@/lib/security/rasp/queue";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";

const m = getMessage();
const FILTER = { timeLimit: { start: "2026-10-23T00:00:00.000Z", end: "2026-10-30T00:00:00.000Z" } };
const ITEM: RaspQueueItem = {
	app: "orders-api",
	attack: "sql_injection",
	rule: "sqli.userinput",
	route: "/api/orders/:id",
	key: JSON.stringify(["orders-api", "sql_injection", "sqli.userinput", "/api/orders/:id"]),
	events: 12,
	firstSeen: "2026-10-28T09:00:00.000Z",
	lastSeen: "2026-10-29T11:00:00.000Z",
	methods: ["GET"],
	example: { eventId: "e", sink: "pg.query", inputKey: "query.id", source: "request", language: "node", framework: "express", cve: "", snippet: null },
	allowList: null,
	source: "app",
	canBlock: true,
	canPatch: true,
	decision: null,
	stillReported: false,
};
const DECISION: RaspQueueDecisionView = {
	id: "ckqueuedecision0000000001",
	app: "billing",
	attack: "outbound",
	rule: "outbound.not_allowed",
	route: "",
	action: "allow",
	change: { kind: "allow", list: "outboundHosts", value: "partner.example.com", added: true },
	note: null,
	snoozeUntil: null,
	decidedAt: "2026-10-29T10:00:00.000Z",
	decidedBy: "Rae",
};
const data = (over: Partial<RaspQueueResponse> = {}): RaspQueueResponse => ({ items: [ITEM], decisions: [DECISION], canManage: true, storesContent: false, unavailable: false, ...over });

let ping = "success";
let reply: (url: string, body: unknown) => { status: number; body: unknown };

beforeEach(() => {
	mockSearch = new URLSearchParams();
	ping = "success";
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return ping;
		if (selector === getFilterDetails) return FILTER;
		return undefined;
	});
	reply = () => ({ status: 200, body: { data: data() } });
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const r = reply(String(url), init?.body ? JSON.parse(String(init.body)) : undefined);
		return { ok: r.status < 400, status: r.status, json: async () => r.body } as Response;
	}) as unknown as typeof fetch;
});

const posts = () => (global.fetch as jest.Mock).mock.calls.map(([u, init]) => ({ url: String(u), body: init?.body ? JSON.parse(String(init.body)) : undefined }));

it("shows a loading state until the environment is reachable", () => {
	ping = "pending";
	render(<RaspDecisionQueue />);
	expect(screen.getByText(/Loading/)).toBeInTheDocument();
	expect(global.fetch).not.toHaveBeenCalled();
});

it("lists open groups with their counts and example, and asks for the window", async () => {
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText("sqli.userinput")).toBeInTheDocument());
	expect(screen.getByText("pg.query")).toBeInTheDocument();
	expect(screen.getByText("query.id")).toBeInTheDocument();
	expect(screen.getByText(m.RASP_QUEUE_EXAMPLE_NO_SNIPPET)).toBeInTheDocument();
	expect(posts()[0]).toEqual({ url: "/api/app-security/rasp/queue", body: { timeLimit: FILTER.timeLimit } });
});

it("posts a block decision with the group's key, then reloads", async () => {
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText("sqli.userinput")).toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_BLOCK }));
	expect(screen.getByText(m.RASP_QUEUE_BLOCK_CONFIRM(m.RASP_ATTACK_LABELS.sql_injection, "orders-api"))).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_CONFIRM }));
	await waitFor(() => expect(posts().some((p) => p.url === "/api/app-security/rasp/queue/decisions")).toBe(true));
	const sent = posts().find((p) => p.url === "/api/app-security/rasp/queue/decisions")!;
	expect(sent.body).toMatchObject({ app: "orders-api", attack: "sql_injection", rule: "sqli.userinput", route: "/api/orders/:id", action: "block" });
	await waitFor(() => expect(posts().filter((p) => p.url === "/api/app-security/rasp/queue").length).toBe(2));
});

it("shows the server's refusal of a decision", async () => {
	reply = (url) => (url.endsWith("/decisions") ? { status: 409, body: { err: m.RASP_QUEUE_CONFLICT } } : { status: 200, body: { data: data() } });
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText("sqli.userinput")).toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_SNOOZE }));
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_CONFIRM }));
	await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(m.RASP_QUEUE_CONFLICT));
});

it("lists decisions in force with undo", async () => {
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText("sqli.userinput")).toBeInTheDocument());
	fireEvent.click(screen.getByRole("tab", { name: m.RASP_QUEUE_TAB_DECIDED }));
	expect(screen.getByText(m.RASP_QUEUE_CHANGE_ALLOW("partner.example.com"))).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_UNDO }));
	await waitFor(() => expect(posts().some((p) => p.url === `/api/app-security/rasp/queue/decisions/${DECISION.id}/undo`)).toBe(true));
});

it("offers no decisions to a caller who may only read", async () => {
	reply = () => ({ status: 200, body: { data: data({ canManage: false }) } });
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText(m.RASP_QUEUE_READ_ONLY)).toBeInTheDocument());
	expect(screen.queryByRole("button", { name: m.RASP_QUEUE_ACTION_BLOCK })).not.toBeInTheDocument();
});

// SHIELD: RASP decisions in plain words — found 2026-11-16: rows showed only a
// rule id, "Sink startup" and disabled buttons, so nobody could tell what a
// row meant or what to do.
it("says what happened and what to do, and offers only the decisions that apply", async () => {
	const baseline: RaspQueueItem = {
		...ITEM,
		app: "fairlyfam-api",
		attack: "baseline",
		rule: "baseline.config_key_unpinned",
		route: "",
		key: JSON.stringify(["fairlyfam-api", "baseline", "baseline.config_key_unpinned", ""]),
		methods: [],
		example: { ...ITEM.example, sink: "startup", inputKey: "" },
		canBlock: false,
		canPatch: false,
	};
	reply = () => ({ status: 200, body: { data: data({ items: [baseline, ITEM], decisions: [] }) } });
	render(<RaspDecisionQueue />);
	const words = m.RASP_EXPLAIN_BASELINE["baseline.config_key_unpinned"];
	await waitFor(() => expect(screen.getByText(words.title)).toBeInTheDocument());
	expect(screen.getByText(words.what)).toBeInTheDocument();
	expect(screen.getByText(words.fix)).toBeInTheDocument();
	expect(screen.getByText(m.RASP_QUEUE_AT_STARTUP)).toBeInTheDocument();
	const row = screen.getByRole("listitem", { name: m.RASP_QUEUE_DECIDE_FOR(m.RASP_ATTACK_LABELS.baseline, m.RASP_QUEUE_AT_STARTUP) });
	const names = Array.from(row.querySelectorAll("button, a")).map((b) => b.textContent);
	expect(names).toEqual(expect.arrayContaining([m.RASP_QUEUE_ACTION_DISMISS, m.RASP_QUEUE_ACTION_SNOOZE]));
	expect(names).not.toContain(m.RASP_QUEUE_ACTION_BLOCK);
	expect(names).not.toContain(m.RASP_QUEUE_ACTION_PATCH);
	expect(names).not.toContain(m.RASP_QUEUE_CREATE_RULE);
	// An attack keeps its type as the title and its own words.
	expect(screen.getByText(m.RASP_EXPLAIN_ATTACK.sql_injection.what)).toBeInTheDocument();
});

it("shows the empty state", async () => {
	reply = () => ({ status: 200, body: { data: data({ items: [], decisions: [] }) } });
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText(m.RASP_QUEUE_EMPTY_TITLE)).toBeInTheDocument());
});

it("shows the error state with a retry", async () => {
	reply = () => ({ status: 500, body: { err: "x" } });
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText(m.RASP_QUEUE_LOAD_FAILED)).toBeInTheDocument());
	reply = () => ({ status: 200, body: { data: data() } });
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_RETRY }));
	await waitFor(() => expect(screen.getByText("sqli.userinput")).toBeInTheDocument());
});

it("shows the server's refusal when the caller may not read", async () => {
	reply = () => ({ status: 403, body: { err: "Your role does not allow this." } });
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText("Your role does not allow this.")).toBeInTheDocument());
});

it("leaves the app's virtual_patch mode alone unless the reviewer opts in, and warns about it", async () => {
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText("sqli.userinput")).toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_PATCH }));
	const box = screen.getByRole("checkbox", { name: m.RASP_QUEUE_PATCH_ENFORCE });
	expect(box).not.toBeChecked();
	expect(screen.getByText(m.RASP_QUEUE_PATCH_ENFORCE_WARNING)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_CONFIRM }));
	await waitFor(() => expect(posts().some((p) => p.url === "/api/app-security/rasp/queue/decisions")).toBe(true));
	expect(posts().find((p) => p.url === "/api/app-security/rasp/queue/decisions")!.body).toMatchObject({ action: "patch", enforce: false });
});

// SHIELD: decisions in one place — a decoy group Edge reported says so, says
// what Block will change at Edge, and sends its source so the server changes
// Edge's decoy action rather than the app's settings.
it("blocks an Edge decoy group at Edge, saying what that changes", async () => {
	const decoy: RaspQueueItem = {
		...ITEM,
		app: "base316",
		attack: "deception",
		rule: "deception.hit",
		route: "",
		key: JSON.stringify(["base316", "deception", "deception.hit", ""]),
		example: { ...ITEM.example, sink: "edge.deception", inputKey: "", source: "" },
		source: "edge",
		canPatch: false,
	};
	reply = () => ({ status: 200, body: { data: data({ items: [decoy], decisions: [{ ...DECISION, app: "ispector", attack: "deception", rule: "deception.hit", action: "block", change: { kind: "edge_deception", before: null } }] }) } });
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByText("deception.hit")).toBeInTheDocument());
	expect(screen.getByText(`· ${m.RASP_QUEUE_SOURCE_EDGE}`)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_BLOCK }));
	expect(screen.getByText(m.RASP_QUEUE_BLOCK_CONFIRM_EDGE_DECEPTION)).toBeInTheDocument();
	expect(screen.queryByText(/refused with a 403/)).not.toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_CONFIRM }));
	await waitFor(() => expect(posts().some((p) => p.url === "/api/app-security/rasp/queue/decisions")).toBe(true));
	expect(posts().find((p) => p.url === "/api/app-security/rasp/queue/decisions")!.body).toMatchObject({ app: "base316", attack: "deception", action: "block", source: "edge" });
	fireEvent.click(screen.getByRole("tab", { name: m.RASP_QUEUE_TAB_DECIDED }));
	expect(screen.getByText(m.RASP_QUEUE_CHANGE_EDGE_DECEPTION)).toBeInTheDocument();
});

it.each([
	["edge", "edge.deception"],
	["app", "http.request"],
] as const)("names the control that has not applied a decision still reported by %s", async (source, sink) => {
	const shown: string = source === "edge" ? m.RASP_QUEUE_STILL_REPORTED_EDGE : m.RASP_QUEUE_STILL_REPORTED;
	const hidden: string = source === "edge" ? m.RASP_QUEUE_STILL_REPORTED : m.RASP_QUEUE_STILL_REPORTED_EDGE;
	const decision = { ...DECISION, app: "demo", attack: "deception", rule: "deception.hit", route: "/.git/config", action: "block" as const };
	const item: RaspQueueItem = {
		...ITEM,
		app: "demo",
		attack: "deception",
		rule: "deception.hit",
		route: "/.git/config",
		key: JSON.stringify(["demo", "deception", "deception.hit", "/.git/config"]),
		example: { ...ITEM.example, sink },
		source,
		decision,
		stillReported: true,
	};
	reply = () => ({ status: 200, body: { data: data({ items: [item], decisions: [decision] }) } });
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByRole("tab", { name: m.RASP_QUEUE_TAB_DECIDED })).toBeInTheDocument());
	fireEvent.click(screen.getByRole("tab", { name: m.RASP_QUEUE_TAB_DECIDED }));
	await waitFor(() => expect(screen.getByText(shown)).toBeInTheDocument());
	expect(screen.queryByText(hidden)).not.toBeInTheDocument();
});

it("sends an Edge group to its requests and clients, and offers a rule only on an SDK group", async () => {
	const edge: RaspQueueItem = { ...ITEM, app: "demo", attack: "deception", rule: "deception.hit", route: "/.git/config", key: JSON.stringify(["demo", "deception", "deception.hit", "/.git/config"]), source: "edge" };
	reply = () => ({ status: 200, body: { data: data({ items: [edge], decisions: [] }) } });
	render(<RaspDecisionQueue />);
	const link = await screen.findByRole("link", { name: m.RASP_QUEUE_SEE_REQUESTS });
	// The window that holds the group rides along (it depends on the fixture's age).
	expect(link.getAttribute("href")).toMatch(new RegExp(`^${RUNTIME_EVENTS_PATH}\\?source=waf&app=demo&category=decoy&path=%2F\\.git&window=(24h|7d|30d)$`));
	expect(screen.queryByRole("link", { name: m.RASP_QUEUE_CREATE_RULE })).toBeNull();
});

it("opens on one group from a link, and shows all again", async () => {
	const other: RaspQueueItem = { ...ITEM, rule: "sqli.other", key: "other" };
	mockSearch = new URLSearchParams({ group: ITEM.key });
	reply = () => ({ status: 200, body: { data: data({ items: [ITEM, other], decisions: [] }) } });
	render(<RaspDecisionQueue />);
	await screen.findByText(m.RASP_QUEUE_FOCUS);
	expect(screen.getByText(ITEM.rule)).toBeInTheDocument();
	expect(screen.queryByText("sqli.other")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_FOCUS_CLEAR }));
	expect(screen.getByText("sqli.other")).toBeInTheDocument();
});

it("says so when the linked group is not in the time range", async () => {
	mockSearch = new URLSearchParams({ group: "gone" });
	render(<RaspDecisionQueue />);
	expect(await screen.findByText(m.RASP_QUEUE_FOCUS_GONE)).toBeInTheDocument();
});
