/**
 * @jest-environment jsdom
 *
 * SHIELD: Threat intel, outcome first. The page leads with what matched the
 * environment's traffic: counts for 24 hours / 7 / 30 days, each match with
 * what was involved and whether it was blocked, opening the detection it
 * raised, with indicator enrichment links. Empty states say whether anything
 * is checked; with no feed on, one click turns the free feeds on (their
 * licenses shown first). Actions a reader cannot take are disabled with why;
 * loading and errors are shown.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/security/threat-intel" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ThreatIntel from "@/components/(playground)/security/automation/threat-intel";
import getMessage from "@/constants/messages";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { BUILTIN_FEEDS, type FeedView, type MatchActivity, type ThreatIntelActivity, type ThreatIntelOverview } from "@/lib/security/threat-intel/shared";

const m = getMessage();
const store = useRootStore as unknown as jest.Mock;
let fetchMock: jest.Mock;

function json(body: unknown, status = 200) {
	return Promise.resolve({ ok: status < 400, status, json: async () => body } as Response);
}

const NOW = new Date();
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const feed = (over: Partial<FeedView> = {}): FeedView => ({
	id: "f1",
	name: "Feodo",
	kind: "builtin",
	url: "https://feodotracker.abuse.ch/x",
	collection: "feodo_recommended",
	hasCredential: false,
	enabled: true,
	enforceAtEdge: false,
	defaultConfidence: 85,
	ttlDays: 30,
	refreshMinutes: 360,
	lastFetchedAt: ago(1),
	lastStatus: "ok",
	lastError: null,
	indicatorCount: 42,
	license: "CC0",
	...over,
});

const overview = (over: Partial<ThreatIntelOverview> = {}): ThreatIntelOverview => ({
	feeds: [feed()],
	builtins: [...BUILTIN_FEEDS],
	counts: { indicators: 42, manual: 0, expiringSoon: 0, matches24h: 0, edgeEntries: 0 },
	matches: [],
	canManage: true,
	...over,
});

const match = (over: Partial<MatchActivity> = {}): MatchActivity => ({
	id: "tm_1",
	indicatorId: "ind_1",
	type: "ip",
	value: "1.2.3.4",
	field: "edge_client",
	confidence: 90,
	source: "Feodo",
	count: 12,
	firstAt: ago(3),
	lastAt: ago(2),
	alertId: "al_1",
	involved: "checkout",
	involvedKind: "app",
	blocked: true,
	...over,
});

const activity = (over: Partial<ThreatIntelActivity> = {}): ThreatIntelActivity => ({
	counts: { day: 1, week: 2, month: 2 },
	items: [match(), match({ id: "tm_2", value: "evil.example", type: "domain", field: "egress_domain", involved: "claude-code", involvedKind: "agent", blocked: false, alertId: null, lastAt: ago(24 * 5) })],
	indicatorsChecked: 42,
	feedsOn: 1,
	generatedAt: NOW.toISOString(),
	...over,
});

type Routes = { overview?: () => Promise<Response>; matches?: () => Promise<Response>; indicators?: () => Promise<Response> };

function serve(routes: Routes) {
	fetchMock.mockImplementation((url: string, init?: RequestInit) => {
		if (init?.method && init.method !== "GET") return json({}, 201);
		if (url.includes("/matches")) return (routes.matches ?? (() => json(activity())))();
		if (url.includes("/indicators")) return (routes.indicators ?? (() => json({ items: [] })))();
		return (routes.overview ?? (() => json(overview())))();
	});
}

beforeEach(() => {
	store.mockImplementation((selector: unknown) => {
		if (selector === getCurrentProject) return { id: "proj_a" };
		if (selector === getDatabaseConfigList) return [{ id: "db_a", isCurrent: true }];
		return undefined;
	});
	fetchMock = jest.fn();
	global.fetch = fetchMock as unknown as typeof fetch;
});

describe("Seen in your traffic", () => {
	it("comes first, with counts for 24 hours, 7 and 30 days", async () => {
		serve({});
		render(<ThreatIntel />);
		const seen = await screen.findByRole("region", { name: m.TI_SEEN_TITLE });
		const sections = screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"));
		expect(sections).toEqual(["ti-seen-title", "ti-sources-title", "ti-indicators-title"]);
		expect(within(seen).getByRole("button", { name: new RegExp(m.TI_SEEN_WINDOW_LABELS[1]) })).toHaveTextContent("1");
		expect(within(seen).getByRole("button", { name: new RegExp(m.TI_SEEN_WINDOW_LABELS[30]) })).toHaveTextContent("2");
	});

	it("lists each match with what was involved, whether it was blocked, and a link to its detection", async () => {
		serve({});
		render(<ThreatIntel />);
		const rows = await screen.findAllByTestId("ti-match-row");
		expect(rows).toHaveLength(2);
		const first = within(rows[0]);
		expect(first.getByText("1.2.3.4")).toBeInTheDocument();
		expect(first.getByText("checkout")).toBeInTheDocument();
		expect(first.getByText(m.TI_INVOLVED_KIND_LABELS.app)).toBeInTheDocument();
		expect(first.getByText(m.TI_OUTCOME_BLOCKED)).toBeInTheDocument();
		// SHIELD: workspace isolation — the alert page is Engineering's, so in Security the detection is named, not linked.
		expect(first.queryByRole("link", { name: m.TI_OPEN_DETECTION_ARIA("1.2.3.4") })).toBeNull();
		expect(first.getByText(m.TI_DETECTION_RECORDED)).toBeInTheDocument();
		expect(first.getByTestId("indicator-links")).toBeInTheDocument();
		const second = within(rows[1]);
		expect(second.getByText(m.TI_INVOLVED_KIND_LABELS.agent)).toBeInTheDocument();
		expect(second.getByText(m.TI_OUTCOME_ALLOWED)).toBeInTheDocument();
		expect(second.getByText(m.TI_NO_DETECTION)).toBeInTheDocument();
		expect(second.queryByRole("link", { name: m.TI_OPEN_DETECTION_ARIA("evil.example") })).toBeNull();
	});

	it("narrows to a window when its count is clicked", async () => {
		serve({});
		render(<ThreatIntel />);
		await screen.findAllByTestId("ti-match-row");
		fireEvent.click(screen.getByRole("button", { name: new RegExp(m.TI_SEEN_WINDOW_LABELS[1]) }));
		expect(screen.getAllByTestId("ti-match-row")).toHaveLength(1);
	});

	it("says nothing matched in 30 days, and how many indicators are checked", async () => {
		serve({ matches: () => json(activity({ counts: { day: 0, week: 0, month: 0 }, items: [], indicatorsChecked: 1234 })) });
		render(<ThreatIntel />);
		const empty = await screen.findByTestId("ti-no-matches");
		expect(within(empty).getByText(m.TI_SEEN_NO_MATCHES)).toBeInTheDocument();
		expect(within(empty).getByText(m.TI_SEEN_CHECKING(1234))).toBeInTheDocument();
		expect(screen.queryByTestId("ti-free-feeds")).toBeNull();
	});

	it("says nothing is checked when there are no feeds, and offers the free feeds with their licenses", async () => {
		serve({ overview: () => json(overview({ feeds: [], counts: { indicators: 0, manual: 0, expiringSoon: 0, matches24h: 0, edgeEntries: 0 } })), matches: () => json(activity({ counts: { day: 0, week: 0, month: 0 }, items: [], indicatorsChecked: 0, feedsOn: 0 })) });
		render(<ThreatIntel />);
		expect(await screen.findByText(m.TI_SEEN_NOTHING_CHECKED, { exact: false })).toBeInTheDocument();
		const free = screen.getByTestId("ti-free-feeds");
		for (const b of BUILTIN_FEEDS) expect(within(free).getByText(b.name)).toBeInTheDocument();
		expect(within(free).getAllByText(new RegExp("^License:")).length).toBe(BUILTIN_FEEDS.length);
		expect(within(free).getByRole("button", { name: m.TI_FREE_FEEDS_ACTION })).toBeEnabled();
	});

	it("shows loading, then an error, without hiding the rest of the page", async () => {
		let fail: (r: Response) => void = () => undefined;
		serve({ matches: () => new Promise<Response>((resolve) => (fail = resolve)) });
		render(<ThreatIntel />);
		const seen = await screen.findByRole("region", { name: m.TI_SEEN_TITLE });
		expect(within(seen).getByLabelText(m.PB_LOADING)).toBeInTheDocument();
		fail({ ok: false, status: 500, json: async () => ({ err: "boom" }) } as Response);
		expect(await within(seen).findByRole("alert")).toHaveTextContent("boom");
		expect(screen.getByRole("region", { name: m.TI_SOURCES_TITLE })).toBeInTheDocument();
	});

	it("shows the page's loading state and its error", async () => {
		serve({ overview: () => new Promise<Response>(() => undefined) });
		const { unmount } = render(<ThreatIntel />);
		expect(await screen.findByLabelText(m.PB_LOADING)).toBeInTheDocument();
		unmount();
		serve({ overview: () => json({ err: "Could not read" }, 500) });
		render(<ThreatIntel />);
		expect(await screen.findByRole("alert")).toHaveTextContent("Could not read");
	});
});

describe("Sources", () => {
	it("turns on the free feeds in one click: adds the missing ones and switches a stopped one on", async () => {
		const off = feed({ id: "f_drop4", name: "Spamhaus DROP (IPv4)", collection: "spamhaus_drop_v4", enabled: false });
		serve({ overview: () => json(overview({ feeds: [off] })), matches: () => json(activity({ items: [], counts: { day: 0, week: 0, month: 0 }, indicatorsChecked: 0, feedsOn: 0 })) });
		render(<ThreatIntel />);
		fireEvent.click(await screen.findByRole("button", { name: m.TI_FREE_FEEDS_ACTION }));
		await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET")).toHaveLength(BUILTIN_FEEDS.length));
		const writes = fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET");
		const put = writes.find(([, init]) => init.method === "PUT");
		expect(put?.[0]).toBe("/api/security/threat-intel/feeds/f_drop4");
		expect(JSON.parse(put?.[1].body)).toMatchObject({ enabled: true, collection: "spamhaus_drop_v4" });
		const posted = writes.filter(([, init]) => init.method === "POST").map(([, init]) => JSON.parse(init.body));
		expect(posted.map((b) => b.collection).sort()).toEqual(BUILTIN_FEEDS.map((b) => b.key).filter((k) => k !== "spamhaus_drop_v4").sort());
		for (const b of posted) expect(b).toMatchObject({ kind: "builtin", enforceAtEdge: false });
	});

	it("does not offer the free feeds when a feed is on, and shows each feed's state", async () => {
		serve({ overview: () => json(overview({ feeds: [feed(), feed({ id: "f2", name: "Broken list", kind: "txt", enabled: false, lastStatus: "failed", lastError: "http_404", license: null })] })) });
		render(<ThreatIntel />);
		const sources = await screen.findByRole("region", { name: m.TI_SOURCES_TITLE });
		expect(within(sources).queryByTestId("ti-free-feeds")).toBeNull();
		expect(within(sources).getByText(m.TI_FEED_ON)).toBeInTheDocument();
		expect(within(sources).getByText(m.TI_FEED_OFF)).toBeInTheDocument();
		expect(within(sources).getByText(m.TI_FETCH_ERRORS("http_404"))).toBeInTheDocument();
	});
});

describe("permissions", () => {
	it("a reader sees every action disabled with why, and no row actions", async () => {
		serve({ overview: () => json(overview({ feeds: [feed({ enabled: false })], canManage: false })), matches: () => json(activity({ items: [], counts: { day: 0, week: 0, month: 0 } })), indicators: () => json({ items: [{ id: "i1", type: "ip", value: "198.51.100.9", confidence: 80, source: "manual", description: "", lastSeenAt: ago(1), expiresAt: null, manual: true }] }) });
		render(<ThreatIntel />);
		const free = await screen.findByRole("button", { name: m.TI_FREE_FEEDS_ACTION });
		expect(free).toBeDisabled();
		expect(screen.getByRole("button", { name: m.TI_ADD_FEED })).toBeDisabled();
		expect(screen.getByRole("button", { name: m.TI_ADD_MANUAL })).toBeDisabled();
		for (const gate of screen.getAllByTestId("ti-gated")) expect(gate).toHaveAttribute("title", m.TI_NEEDS_MANAGE);
		expect(await screen.findByText("198.51.100.9")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: m.TI_REFRESH })).toBeNull();
		expect(screen.queryByRole("button", { name: m.TI_ENABLE })).toBeNull();
		expect(screen.queryByRole("button", { name: m.PB_DELETE })).toBeNull();
		expect(screen.getByRole("checkbox", { name: m.TI_COL_EDGE })).toBeDisabled();
	});

	it("a manager can open the paste form and remove indicators", async () => {
		serve({ indicators: () => json({ items: [{ id: "i1", type: "ip", value: "198.51.100.9", confidence: 80, source: "manual", description: "", lastSeenAt: ago(1), expiresAt: null, manual: true }] }) });
		render(<ThreatIntel />);
		fireEvent.click(await screen.findByRole("button", { name: m.TI_ADD_MANUAL }));
		expect(screen.getByLabelText(m.TI_PASTE)).toBeInTheDocument();
		expect((await screen.findAllByRole("button", { name: m.PB_DELETE })).length).toBe(2);
	});
});
