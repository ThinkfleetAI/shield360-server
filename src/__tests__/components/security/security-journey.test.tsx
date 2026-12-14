/**
 * @jest-environment jsdom
 *
 * SHIELD: security journey page — the tier, the milestone track and the
 * recommendation table from the route's answer; every count narrows the table
 * (drill down); a row opens its detail with the open apps linked to their
 * pages; dismissing needs a reason and posts it; a provider (comment only)
 * sees no dismiss or assign; loading, denied and error states.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/security/journey" }));

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import SecurityJourney, { NO_FILTERS, filterRecommendations, subjectHref } from "@/components/(playground)/security/journey/security-journey";
import getMessage from "@/constants/messages";
import { buildJourney, type JourneyFacts } from "@/lib/security/journey/engine";
import type { SecurityJourneyView } from "@/lib/security/journey/shared";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();
const store = useRootStore as unknown as jest.Mock;
let fetchMock: jest.Mock;
const NOW = new Date("2026-12-01T12:00:00Z");

const facts: JourneyFacts = {
	apps: [
		{ name: "shop", sdk: "monitoring", edge: "behind", monitorRoutes: ["/login"] },
		{ name: "api", sdk: "not_reporting", edge: "none", monitorRoutes: [] },
	],
	edgeInstances: 1,
	hosts: [],
	connectors: [],
	alertChannels: [{ enabled: true, lastTestOk: true }],
	kev: [],
	patches: { active: 0, verifiedMonitoring: [] },
	thresholdRules: 1,
	threatIntelFeeds: [],
	playbooks: [],
	redTeam: { lastCompletedAt: null },
	sso: { samlEnabled: false, enforced: false },
	retention: { chosen: true },
	siem: [],
};

const view = (over: Partial<SecurityJourneyView> = {}): SecurityJourneyView => ({ ...buildJourney(facts, [], NOW), canManage: true, canComment: true, members: [{ userId: "u1", name: "Bea" }], ...over });

function json(body: unknown, status = 200) {
	return Promise.resolve({ ok: status < 400, status, json: async () => body } as Response);
}

beforeEach(() => {
	store.mockImplementation((selector: unknown) => {
		if (selector === getCurrentProject) return { id: "proj_a" };
		if (selector === getDatabaseConfigList) return [{ id: "db_a", isCurrent: true }];
		return undefined;
	});
	fetchMock = jest.fn((url: string, init?: RequestInit) => {
		if (String(url).endsWith("/comments")) return json({ comments: [] });
		if (init?.method === "POST") return json({ ok: true });
		return json(view());
	});
	global.fetch = fetchMock as unknown as typeof fetch;
});

const titleOf = (id: keyof typeof m.SJ_REC) => m.SJ_REC[id].title;

describe("pure helpers", () => {
	it("filters by status, category, level and text, highest impact first", () => {
		const rows = view().recommendations;
		expect(filterRecommendations(rows, { ...NO_FILTERS, category: "governance" }, titleOf).every((r) => r.category === "governance")).toBe(true);
		expect(filterRecommendations(rows, { ...NO_FILTERS, text: "api" }, titleOf).map((r) => r.id)).toEqual(["visibility.sdk_all_apps", "protection.edge_all_apps"]);
		expect(filterRecommendations(rows, { ...NO_FILTERS, ids: ["detection.red_team"] }, titleOf).map((r) => r.id)).toEqual(["detection.red_team"]);
		const bronze = filterRecommendations(rows, { ...NO_FILTERS, level: "bronze" }, titleOf);
		expect(bronze[bronze.length - 1].impact).toBe("low");
	});

	it("an open app opens its own page; a route opens the app's protection", () => {
		expect(subjectHref({ id: "visibility.sdk_all_apps", href: "/waf-rasp" }, "api")).toBe("/application-security/api");
		expect(subjectHref({ id: "protection.waf_block", href: "/x" }, "shop /login")).toBe("/application-security/shop?tab=protection");
		expect(subjectHref({ id: "protection.kev_protected", href: "/security/vulnerabilities" }, "CVE-1")).toBe("/security/vulnerabilities");
	});
});

describe("the page", () => {
	it("shows the tier, milestones and recommendations, and drills down from the counts", async () => {
		render(<SecurityJourney />);
		expect(await screen.findByText(m.SJ_TIER_LABELS.starter)).toBeTruthy();
		expect(screen.getByText(m.SJ_MILESTONES)).toBeTruthy();
		expect(screen.getByText(titleOf("detection.red_team"))).toBeTruthy();
		// The Governance tile narrows the table to its recommendations.
		fireEvent.click(screen.getByRole("button", { name: new RegExp(m.SJ_CATEGORY_LABELS.governance) }));
		expect(screen.queryByText(titleOf("detection.red_team"))).toBeNull();
		expect(screen.getByText(titleOf("governance.sso_enforced"))).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.SJ_CLEAR_FILTERS }));
		expect(screen.getByText(titleOf("detection.red_team"))).toBeTruthy();
		// The Gold milestone narrows to Gold.
		fireEvent.click(screen.getByRole("button", { name: m.SJ_MILESTONE_OPEN(m.SJ_TIER_LABELS.gold, m.SJ_MILESTONE_LABELS.upcoming) }));
		expect(screen.queryByText(titleOf("visibility.first_app"))).toBeNull();
		expect(screen.getByText(titleOf("detection.red_team"))).toBeTruthy();
	});

	it("opens a recommendation with its open apps linked, and dismisses with a reason", async () => {
		render(<SecurityJourney />);
		fireEvent.click(await screen.findByRole("button", { name: titleOf("visibility.sdk_all_apps") }));
		expect(screen.getByRole("link", { name: "api" }).getAttribute("href")).toBe("/application-security/api");
		const dismiss = screen.getByRole("button", { name: m.SJ_DISMISS });
		expect(dismiss.hasAttribute("disabled") || dismiss.getAttribute("aria-disabled") === "true" || dismiss.hasAttribute("data-disabled")).toBe(true);
		fireEvent.change(screen.getByPlaceholderText(m.SJ_DISMISS_REASON_HINT), { target: { value: "Legacy app, retiring in Q1" } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.SJ_DISMISS }));
		});
		await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));
		const [url, init] = fetchMock.mock.calls.find(([, i]) => i?.method === "POST")!;
		expect(url).toBe("/api/security/journey/visibility.sdk_all_apps");
		expect(JSON.parse(String(init.body))).toEqual({ action: "dismiss", reason: "Legacy app, retiring in Q1" });
	});

	it("a provider sees comments but no dismiss or assign", async () => {
		fetchMock.mockImplementation((url: string) => (String(url).endsWith("/comments") ? json({ comments: [{ id: "c1", author: "Pat", provider: "acme", body: "We can help", createdAt: NOW.toISOString() }] }) : json(view({ canManage: false, canComment: true, members: [] }))));
		render(<SecurityJourney />);
		fireEvent.click(await screen.findByRole("button", { name: titleOf("detection.red_team") }));
		expect(await screen.findByText("We can help")).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.SJ_DISMISS })).toBeNull();
		expect(screen.queryByRole("button", { name: m.SJ_ASSIGN })).toBeNull();
		expect(screen.getByRole("button", { name: m.SJ_COMMENT_SEND })).toBeTruthy();
	});

	it("shows loading, then a refusal or an error with a retry", async () => {
		fetchMock.mockImplementation(() => json({ err: "nope" }, 403));
		const { unmount } = render(<SecurityJourney />);
		expect(screen.getByLabelText(m.SJ_LOADING)).toBeTruthy();
		expect(await screen.findByText("nope")).toBeTruthy();
		unmount();
		fetchMock.mockImplementation(() => json({ err: "broken" }, 500));
		render(<SecurityJourney />);
		expect(await screen.findByText("broken")).toBeTruthy();
		const retry = screen.getByRole("button", { name: m.SJ_RETRY });
		fetchMock.mockImplementation(() => json(view()));
		fireEvent.click(retry);
		expect(await screen.findByText(m.SJ_TIER_LABELS.starter)).toBeTruthy();
		expect(within(document.body).getByText(m.SJ_RECOMMENDATIONS)).toBeTruthy();
	});
});
