/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from "@testing-library/react";
import * as m from "@/constants/messages/en";
import AppsList from "@/components/(playground)/application-security/apps-list";
import type { ApplicationSecurityApp, ApplicationSecurityList } from "@/lib/application-security/shared";

// SHIELD: Application security — the apps list: each count opens the tab behind
// it, tiles filter in place, and what is hidden or unavailable never reads as
// zero.

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({ project: { current: { id: "p1" } } }) }));

type Load = { state: string; data?: ApplicationSecurityList; message?: string };
const mockReload = jest.fn();
let mockLoad: Load;
jest.mock("@/components/(playground)/security/code/shared", () => ({
	useCodeSecurityLoad: () => ({ load: mockLoad, reload: mockReload, pending: false }),
}));
const mockSources = (status: string) => Object.fromEntries(["analyst", "behavior", "missed_threat", "email_threat", "violation", "data_protection", "prompt_injection", "rasp_decision", "vulnerability", "sandbox", "waf", "tetragon"].map((s) => [s, { status, count: 0 }]));
let mockDetections: { items: { app: string; status: string; id: string }[]; sources: Record<string, unknown> };
jest.mock("@/components/(playground)/detections/use-detections", () => ({ useDetections: () => mockDetections }));

const app = (name: string, over: Partial<ApplicationSecurityApp> = {}): ApplicationSecurityApp => ({
	app: name,
	agentKey: null,
	runtime: { status: "blocking", lastSeen: null },
	guard: { status: "enforcing", lastSeen: null },
	waf: { status: "block", routes: [] },
	vulnerabilities: { open: 0, reappeared: 0 },
	code: { open: 0, p1: 0, secrets: 0 },
	agent: null,
	...over,
});
const ready = (apps: ApplicationSecurityApp[], over: Partial<ApplicationSecurityList> = {}): Load => ({ state: "ready", data: { apps, restricted: [], unavailable: [], codeTruncated: false, canContain: false, generatedAt: "t", ...over } });
const rows = () => screen.queryAllByTestId("application-security-row").map((r) => within(r).getAllByRole("link")[0].textContent);

beforeEach(() => {
	mockPush.mockReset();
	mockReload.mockReset();
	mockDetections = { items: [], sources: mockSources("ok") };
});

describe("AppsList", () => {
	it("shows each app's protection and links each count to its tab, worst first", () => {
		mockDetections.items = [{ id: "1", app: "shop", status: "open" }];
		mockLoad = ready([app("quiet"), app("shop", { waf: { status: "monitor", routes: [] }, runtime: { status: "monitoring", lastSeen: null }, vulnerabilities: { open: 2, reappeared: 0 }, code: { open: 3, p1: 1, secrets: 0 } })]);
		render(<AppsList />);
		expect(rows()).toEqual(["shop", "quiet"]);
		const shop = screen.getAllByTestId("application-security-row")[0];
		expect(within(shop).getAllByText(m.APPSEC_WAF_LABELS.monitor)).toHaveLength(2);
		expect(within(shop).getByRole("link", { name: `${m.APPSEC_COL_DETECTIONS}: 1` }).getAttribute("href")).toBe("/application-security/shop?tab=detections");
		expect(within(shop).getByRole("link", { name: `${m.APPSEC_COL_VULNERABILITIES}: 2` }).getAttribute("href")).toBe("/application-security/shop?tab=vulnerabilities");
		expect(within(shop).getByRole("link", { name: `${m.APPSEC_COL_CODE}: 3` }).getAttribute("href")).toBe("/application-security/shop?tab=code");
	});

	it("opens the app from anywhere on the row", () => {
		mockLoad = ready([app("team/orders")]);
		render(<AppsList />);
		fireEvent.click(screen.getByTestId("application-security-row"));
		expect(mockPush).toHaveBeenCalledWith("/application-security/team%2Forders");
	});

	it("filters in place with a tile, and clears it", () => {
		mockLoad = ready([app("safe"), app("bare", { runtime: { status: "not_reporting", lastSeen: null }, waf: { status: "none", routes: [] } })]);
		render(<AppsList />);
		const tile = screen.getByRole("button", { name: new RegExp(m.APPSEC_TILE_UNPROTECTED) });
		fireEvent.click(tile);
		expect(rows()).toEqual(["bare"]);
		fireEvent.click(tile);
		expect(rows()).toHaveLength(2);
	});

	it("searches, and offers a way back from nothing", () => {
		mockLoad = ready([app("shop")]);
		render(<AppsList />);
		fireEvent.change(screen.getByLabelText(m.APPSEC_SEARCH), { target: { value: "zzz" } });
		expect(screen.getByText(m.APPSEC_FILTERED_EMPTY)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.APPSEC_CLEAR_FILTER }));
		expect(rows()).toEqual(["shop"]);
	});

	it("says a part is hidden or unavailable rather than showing zero", () => {
		mockLoad = ready([app("shop", { code: null, waf: null })], { restricted: ["code"], unavailable: ["waf"] });
		render(<AppsList />);
		const row = screen.getByTestId("application-security-row");
		expect(within(row).getByText(m.APPSEC_NOT_VISIBLE)).toBeTruthy();
		expect(within(row).getByText(m.APPSEC_NOT_AVAILABLE)).toBeTruthy();
		expect(screen.getByRole("status").textContent).toContain(m.APPSEC_PART_LABELS.waf);
	});

	it("shows no detection count until a source has answered", () => {
		mockDetections.sources = mockSources("denied");
		mockLoad = ready([app("shop")]);
		render(<AppsList />);
		expect(within(screen.getByTestId("application-security-row")).getByText("—")).toBeTruthy();
	});

	it("says what to do with no apps", () => {
		mockLoad = ready([]);
		render(<AppsList />);
		expect(screen.getByText(m.APPSEC_EMPTY)).toBeTruthy();
		// SHIELD: workspace isolation — Setup is Engineering's page: the hint says what to do.
		expect(screen.getByText(m.APPSEC_EMPTY_HINT)).toBeTruthy();
		expect(screen.queryByRole("link", { name: m.APPSEC_EMPTY_ACTION })).toBeNull();
	});

	it("covers forbidden and failed loads, with a retry", () => {
		mockLoad = { state: "forbidden" };
		const { unmount } = render(<AppsList />);
		expect(screen.getByText(m.APPSEC_FORBIDDEN)).toBeTruthy();
		unmount();
		mockLoad = { state: "error" };
		render(<AppsList />);
		expect(screen.getByRole("alert").textContent).toContain(m.APPSEC_LOAD_FAILED);
		fireEvent.click(screen.getByRole("button", { name: m.APPSEC_RETRY }));
		expect(mockReload).toHaveBeenCalled();
	});
});
