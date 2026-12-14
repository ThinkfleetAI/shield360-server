/**
 * @jest-environment jsdom
 *
 * SHIELD: attack map — the page: tiles, the map, countries that narrow the
 * lists, networks that open Investigate, AbuseIPDB only for public networks,
 * and its loading, empty, partial and error states.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import getMessage from "@/constants/messages";
import type { AttackMap } from "@/lib/security/attack-map/shared";

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/components/(playground)/security/live/live-panel", () => ({
	actorHref: (kind: string, value: string) => `/security/investigate?${new URLSearchParams({ [kind]: value }).toString()}`,
}));

import AttackMapView, { ATTACK_MAP_API, countryName } from "@/components/(playground)/security/live/attack-map";

const m = getMessage();

const MAP: AttackMap = {
	at: "2026-12-03T12:00:00.000Z",
	windowMinutes: 60,
	cachedSeconds: 30,
	failed: [],
	totals: { requests: 500, flagged: 120, blocked: 100, attackers: 7, notBlocked: 20, dayBlocked: 2400, dayFlagged: 2600 },
	countries: [
		{ country: "CN", requests: 90, flagged: 80, blocked: 75, attackers: 4 },
		{ country: "RU", requests: 50, flagged: 40, blocked: 25, attackers: 3 },
		{ country: "US", requests: 360, flagged: 0, blocked: 0, attackers: 0 },
	],
	attackers: [
		{ client: "1.2.3.0/24", isNetwork: true, country: "CN", asn: 4134, org: "Chinanet", flagged: 80, blocked: 75, last: null },
		{ client: "5.6.7.0/24", isNetwork: true, country: "RU", asn: 0, org: "", flagged: 40, blocked: 25, last: null },
		{ client: "10.0.0.0/24", isNetwork: true, country: "RU", asn: 0, org: "Internal", flagged: 1, blocked: 0, last: null },
	],
	rules: [{ name: "waf.sqli", flagged: 70, blocked: 70 }],
	paths: [{ name: "/wp-login.php", flagged: 60, blocked: 60 }],
	feed: [
		{ at: "2026-12-03T11:59:00.000Z", client: "1.2.3.0/24", isNetwork: true, country: "CN", org: "Chinanet", method: "POST", path: "/login", rule: "waf.sqli", blocked: true },
		{ at: "2026-12-03T11:58:00.000Z", client: "5.6.7.0/24", isNetwork: true, country: "RU", org: "", method: "GET", path: "/.env", rule: "waf.lfi", blocked: false },
	],
};

let answer: { status: number; body: unknown } | null;
beforeEach(() => {
	window.localStorage.clear();
	answer = { status: 200, body: { data: MAP } };
	global.fetch = jest.fn(async (url: string) => {
		expect(url).toBe(ATTACK_MAP_API);
		if (!answer) throw new Error("network down");
		return { ok: answer.status < 400, status: answer.status, json: async () => answer!.body } as Response;
	}) as unknown as typeof fetch;
});

describe("Attack map", () => {
	it("shows the tiles, the map, the lists and the feed", async () => {
		render(<AttackMapView />);
		expect(screen.getByText(m.AM_LOADING)).toBeTruthy();
		expect(await screen.findByRole("img", { name: m.AM_MAP_LABEL })).toBeTruthy();
		expect(screen.getByText("2,400")).toBeTruthy();
		expect(screen.getByText("20")).toBeTruthy();
		expect(within(screen.getByRole("list", { name: m.AM_COUNTRIES_TITLE })).getAllByRole("button")).toHaveLength(2);
		expect(screen.getByText("waf.sqli", { selector: "span" })).toBeTruthy();
		expect(screen.getByText("/wp-login.php")).toBeTruthy();
		expect(screen.getByText("POST /login")).toBeTruthy();
	});

	it("opens Investigate for a network and offers AbuseIPDB only for public ones", async () => {
		render(<AttackMapView />);
		const link = await screen.findByRole("link", { name: "1.2.3.0/24" });
		expect(link.getAttribute("href")).toBe("/security/investigate?network=1.2.3.0%2F24");
		const abuse = screen.getAllByRole("link", { name: m.AM_ABUSEIPDB });
		expect(abuse.map((a) => a.getAttribute("href"))).toEqual(["https://www.abuseipdb.com/check-block/1.2.3.0/24", "https://www.abuseipdb.com/check-block/5.6.7.0/24"]);
		expect(abuse[0].getAttribute("rel")).toContain("noopener");
	});

	it("narrows the networks and the feed to a country, and back", async () => {
		render(<AttackMapView />);
		const countries = await screen.findByRole("list", { name: m.AM_COUNTRIES_TITLE });
		fireEvent.click(within(countries).getAllByRole("button")[1]);
		expect(screen.getByText(m.AM_SHOWING_COUNTRY(countryName("RU")))).toBeTruthy();
		expect(screen.queryByRole("link", { name: "1.2.3.0/24" })).toBeNull();
		expect(screen.queryByText("POST /login")).toBeNull();
		expect(screen.getByText("GET /.env")).toBeTruthy();
		fireEvent.click(screen.getByText(m.AM_SHOW_ALL));
		expect(screen.getByRole("link", { name: "1.2.3.0/24" })).toBeTruthy();
	});

	it("remembers where the person's apps are", async () => {
		render(<AttackMapView />);
		const select = (await screen.findByRole("combobox")) as HTMLSelectElement;
		fireEvent.change(select, { target: { value: "DE" } });
		expect(select.value).toBe("DE");
		expect(window.localStorage.getItem("shield360.attackMap.home")).toBe("DE");
	});

	it("explains an environment with no Edge traffic", async () => {
		answer = { status: 200, body: { data: { ...MAP, totals: { ...MAP.totals, requests: 0, flagged: 0, blocked: 0 }, countries: [], attackers: [], feed: [], rules: [], paths: [] } } };
		render(<AttackMapView />);
		expect(await screen.findByText(m.AM_EMPTY_TITLE)).toBeTruthy();
		expect(screen.getAllByText(m.AM_NONE).length).toBeGreaterThan(0);
	});

	it("says when part of the map could not be read", async () => {
		answer = { status: 200, body: { data: { ...MAP, failed: ["day"], totals: { ...MAP.totals, dayBlocked: null, dayFlagged: null } } } };
		render(<AttackMapView />);
		expect((await screen.findAllByText(m.AM_PARTIAL)).length).toBeGreaterThan(0);
	});

	it("shows the error and retries", async () => {
		answer = { status: 500, body: { err: m.AM_LOAD_FAILED } };
		render(<AttackMapView />);
		expect(await screen.findByText(m.AM_LOAD_FAILED)).toBeTruthy();
		answer = { status: 200, body: { data: MAP } };
		await act(async () => fireEvent.click(screen.getByText(m.AM_RETRY)));
		expect(await screen.findByRole("img", { name: m.AM_MAP_LABEL })).toBeTruthy();
	});
});
