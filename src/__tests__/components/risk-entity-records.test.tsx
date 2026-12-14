/**
 * @jest-environment jsdom
 *
 * SHIELD: risk drill-down — an entity's page shows the data under its chart:
 * every factor the entity type can have (zero ones said plainly) with its
 * points, count and arrivals per day, and the records behind the score with
 * links to their detail pages. A chart day or a factor narrows the records in
 * place (the filter goes into the records request); loading, error,
 * no-permission and empty states are covered.
 */
import * as React from "react";

type View = { data: unknown; loading: boolean; error: string | null; denied: boolean };
const mockViews: Record<string, View> = {};
const mockUrls: string[] = [];
const blank = (): View => ({ data: null, loading: false, error: null, denied: false });
jest.mock("@/components/(playground)/security/automation/api", () => ({
	useJson: (url: string | null) => {
		if (url) mockUrls.push(url);
		const key = url ? Object.keys(mockViews).find((k) => url.startsWith(k)) : undefined;
		return { ...(key ? mockViews[key] : blank()), reload: jest.fn() };
	},
}));
jest.mock("next/navigation", () => ({ usePathname: () => "/security/risk" }));

import { fireEvent, render, screen, within } from "@testing-library/react";
import { DrillLevel, type Drill } from "@/components/(playground)/security/automation/risk-drill";
import * as m from "@/constants/messages/en";
import { RISK_BREAKDOWN_API, RISK_RECORDS_API } from "@/lib/security/risk/breakdown";

const now = Date.now();
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const DAY = 86_400_000;
const trend = Array.from({ length: 7 }, (_, i) => ({ from: iso((7 - i) * DAY), to: iso((6 - i) * DAY), score: 10 * i, added: i % 2, agedOut: 0 }));
const days = (counts: number[]) => counts.map((count, i) => ({ from: iso((7 - i) * DAY), to: iso((6 - i) * DAY), count }));
const factors = [
	{ category: "detection", points: 40, share: 80, count: 3, latestAt: iso(3_600_000), trend: days([0, 0, 1, 0, 1, 0, 1]) },
	{ category: "policy_violation", points: 10, share: 20, count: 1, latestAt: iso(DAY), trend: days([0, 0, 0, 0, 0, 1, 0]) },
	{ category: "ioc_match", points: 0, share: 0, count: 0, latestAt: null, trend: days([0, 0, 0, 0, 0, 0, 0]) },
];
const breakdown = { entityType: "app", entityKey: "base316", label: "base316", score: 50, raw: 28, at: iso(0), factors: [] };
const item = (over: Record<string, unknown> = {}) => ({
	source: "alert",
	id: "al_1",
	kind: "rasp.attack",
	title: "SQL injection on /login",
	category: "detection",
	severity: "critical",
	confidence: null,
	at: iso(3_600_000),
	base: 30,
	remaining: 29.6,
	adds: 30.1,
	agesOutAt: iso(-13 * DAY),
	entityType: "app",
	entityKey: "base316",
	label: "base316",
	href: "/alerts/alert/al_1",
	eventHref: `/detections/event/${"a".repeat(32)}?source=rasp`,
	...over,
});

const entity: Drill = { type: "all", et: "app", ek: "base316" };

beforeEach(() => {
	for (const k of Object.keys(mockViews)) delete mockViews[k];
	mockUrls.length = 0;
	mockViews[RISK_BREAKDOWN_API] = { ...blank(), data: { breakdown, trend, factors, stored: null, partial: false } };
	mockViews[RISK_RECORDS_API] = { ...blank(), data: { records: { from: iso(14 * DAY), to: iso(0), category: null, items: [item(), item({ id: "al_2", title: "Unapproved model", category: "policy_violation", severity: "warning", eventHref: null, href: "/alerts/alert/al_2" }), item({ source: "case", id: "c1", title: "", kind: "case", category: "policy_violation", severity: "high", eventHref: null, href: "/cases/c1" })], total: 3 }, partial: false } };
});

it("shows the factor breakdown and the records behind the score, each linking to its detail page", () => {
	render(<DrillLevel drill={entity} go={jest.fn()} />);
	const table = screen.getByTestId("risk-factors");
	expect(within(table).getByText(m.ENTITY_RISK_CATEGORY_LABELS.detection)).toBeTruthy();
	expect(within(table).getByText(m.RISKD_SHARE(40, 80))).toBeTruthy();
	// A factor with nothing says so plainly.
	expect(within(table).getByText(m.RISKD_FACTOR_NONE_FOR(m.ENTITY_RISK_CATEGORY_LABELS.ioc_match, m.RISK_ENTITY_LABELS.app, 14))).toBeTruthy();
	const records = screen.getByTestId("risk-records");
	expect(within(records).getByText("SQL injection on /login")).toBeTruthy();
	// The case opens on its own page; the alert's page is another workspace's, so it opens here (and its raw event in replay).
	expect(within(records).getByText(m.RISKD_OPEN_DETAIL.case).closest("a")?.getAttribute("href")).toBe("/cases/c1");
	expect(within(records).queryByText(m.RISKD_OPEN_DETAIL.alert)).toBeNull();
	expect(within(records).getAllByText(m.RISKD_OPEN_RECORD)).toHaveLength(3);
	const event = within(records).getByText(m.RISKD_OPEN_EVENT).closest("a");
	expect(event?.getAttribute("href")).toContain("/detections/event/");
	// The chart is labeled: score axis and day axis.
	expect(screen.getAllByText(m.RISKD_ENTITY_TREND_Y).length).toBeGreaterThan(0);
	expect(screen.getByText(m.RISKD_ENTITY_TREND_X)).toBeTruthy();
});

it("a chart day and a factor narrow the records, and the filter reaches the request", () => {
	const go = jest.fn();
	const { unmount } = render(<DrillLevel drill={entity} go={go} />);
	fireEvent.click(screen.getAllByTestId("risk-entity-bar")[6]);
	expect(go).toHaveBeenLastCalledWith(expect.objectContaining({ et: "app", ek: "base316", from: trend[6].from, to: trend[6].to }));
	fireEvent.click(within(screen.getByTestId("risk-factors")).getByText(m.ENTITY_RISK_CATEGORY_LABELS.detection));
	expect(go).toHaveBeenLastCalledWith(expect.objectContaining({ factor: "detection" }));
	unmount();
	mockUrls.length = 0;
	render(<DrillLevel drill={{ ...entity, factor: "detection", from: trend[6].from, to: trend[6].to }} go={go} />);
	const url = mockUrls.find((u) => u.startsWith(RISK_RECORDS_API))!;
	const q = new URL(url, "http://x").searchParams;
	expect(q.get("factor")).toBe("detection");
	expect(q.get("from")).toBe(trend[6].from);
	expect(q.get("to")).toBe(trend[6].to);
	expect(screen.getAllByTestId("risk-entity-bar")[6].getAttribute("aria-pressed")).toBe("true");
	// The active filters can be cleared.
	fireEvent.click(screen.getByText(m.RISKD_CLEAR_FILTER(m.ENTITY_RISK_CATEGORY_LABELS.detection)));
	expect(go).toHaveBeenLastCalledWith(expect.objectContaining({ factor: undefined, from: trend[6].from }));
});

it("says plainly when a factor has no records, and when the entity type never has it", () => {
	mockViews[RISK_RECORDS_API] = { ...blank(), data: { records: { from: iso(14 * DAY), to: iso(0), category: "ioc_match", items: [], total: 0 }, partial: false } };
	const { unmount } = render(<DrillLevel drill={{ ...entity, factor: "ioc_match" }} go={jest.fn()} />);
	expect(screen.getByText(m.RISKD_RECORDS_NONE(m.ENTITY_RISK_CATEGORY_LABELS.ioc_match, m.RISK_ENTITY_LABELS.app, m.RISKD_RECORDS_LAST(14)))).toBeTruthy();
	unmount();
	render(<DrillLevel drill={{ ...entity, factor: "case" }} go={jest.fn()} />);
	expect(screen.getByText(m.RISKD_RECORDS_NEVER(m.ENTITY_RISK_CATEGORY_LABELS.case, m.RISK_ENTITY_LABELS.app))).toBeTruthy();
});

it("explains a stored score whose records aged out, instead of a bare chart", () => {
	mockViews[RISK_BREAKDOWN_API] = { ...blank(), data: { breakdown: null, trend, factors: factors.map((f) => ({ ...f, points: 0, share: 0 })), stored: { score: 55, computedAt: iso(DAY) }, partial: false } };
	render(<DrillLevel drill={entity} go={jest.fn()} />);
	expect(screen.getByText(m.RISKD_ENTITY_NONE(14))).toBeTruthy();
	expect(screen.getByText((t) => t.startsWith("The risk list showed a score of 55"))).toBeTruthy();
	expect(screen.getByTestId("risk-records")).toBeTruthy();
});

it("covers loading, error and no-permission states for the records", () => {
	mockViews[RISK_RECORDS_API] = { ...blank(), loading: true };
	const a = render(<DrillLevel drill={entity} go={jest.fn()} />);
	expect(screen.getByLabelText(m.PB_LOADING)).toBeTruthy();
	a.unmount();
	mockViews[RISK_RECORDS_API] = { ...blank(), error: "Could not load" };
	const b = render(<DrillLevel drill={entity} go={jest.fn()} />);
	expect(screen.getByText("Could not load")).toBeTruthy();
	b.unmount();
	mockViews[RISK_RECORDS_API] = { ...blank(), denied: true, error: m.PB_DENIED };
	render(<DrillLevel drill={entity} go={jest.fn()} />);
	expect(screen.getByText(m.PB_DENIED)).toBeTruthy();
});
