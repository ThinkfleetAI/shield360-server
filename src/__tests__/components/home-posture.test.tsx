/**
 * @jest-environment jsdom
 *
 * SHIELD: home posture — the funnel, score tiles and health card: loading,
 * error, forbidden and empty states; every count a link to its list; unknown
 * numbers shown as unknown; a tile opening its breakdown and the risk help.
 */

jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));

import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { HomePostureView } from "@/components/(playground)/home/posture/home-posture";
import * as m from "@/constants/messages/en";
import { computeCoverage, computeRiskExposure, type SecurityScores, type TelemetryHealth, type WorkFunnel } from "@/lib/security/home-posture/shared";

const FUNNEL: WorkFunnel = {
	start: "2026-11-24T12:00:00.000Z",
	end: "2026-12-01T12:00:00.000Z",
	observed: 120000,
	events: { total: 50, rasp: 40, host: null, edge: 10 },
	detections: 12,
	triaged: 9,
	escalated: { total: 3, alerts: 2, findings: 1 },
	prevented: { edge: 4, sdk: 11, virtualPatches: null },
	unavailable: ["host"],
	restricted: [],
};

const coverage = computeCoverage({ apps: ["shop", "api"], edgeApps: new Set(["api"]), sdkApps: new Set(), hostAgents: { enrolled: 0, reporting: 0 }, connectors: null });
const SCORES: SecurityScores = {
	generatedAt: "2026-12-01T12:00:00.000Z",
	coverage,
	risk: computeRiskExposure({ cves: { open: 2, kev: 1, critical: 1, high: 1, reached: 0, upgradeOnly: 1, points: 20 }, alerts: { critical: 1, warning: 2, info: 0, acknowledged: 1 }, coverage: coverage.score }),
	openAlerts: { critical: 1, warning: 2, info: 0, acknowledged: 1 },
	unavailable: [],
	restricted: [],
};
const HEALTH: TelemetryHealth = {
	generatedAt: "2026-12-01T12:00:00.000Z",
	kinds: { sdk: { healthy: 2, attention: 1, disconnected: 0 }, edge: { healthy: 1, attention: 0, disconnected: 1 }, host: null, collectors: { healthy: 5, attention: 0, disconnected: 0 }, connectors: null },
	unavailable: ["host"],
	restricted: ["connectors"],
};

const ready = (data = { range: "7d" as const, funnel: FUNNEL, scores: SCORES, health: HEALTH }) => ({ state: "ready" as const, data });

describe("HomePostureView", () => {
	it("shows a skeleton while loading and keeps the range disabled", () => {
		render(<HomePostureView load={{ state: "loading" }} range="7d" onRange={jest.fn()} onRetry={jest.fn()} />);
		expect(screen.getAllByText(m.HOME_POSTURE_LOADING).length).toBeGreaterThan(0);
		expect((screen.getByRole("radio", { name: m.HOME_POSTURE_RANGE["24h"] }) as HTMLButtonElement).disabled).toBe(true);
	});

	it("offers a retry when it fails", () => {
		const onRetry = jest.fn();
		render(<HomePostureView load={{ state: "error" }} range="7d" onRange={jest.fn()} onRetry={onRetry} />);
		expect(screen.getByRole("alert").textContent).toContain(m.HOME_POSTURE_LOAD_FAILED);
		fireEvent.click(screen.getByText(m.HOME_OVERVIEW_RETRY));
		expect(onRetry).toHaveBeenCalled();
	});

	it("says when the role does not include it", () => {
		render(<HomePostureView load={{ state: "forbidden" }} range="7d" onRange={jest.fn()} onRetry={jest.fn()} />);
		expect(screen.getByTestId("home-posture-forbidden").textContent).toContain(m.HOME_POSTURE_FORBIDDEN);
	});

	it("changes the range", () => {
		const onRange = jest.fn();
		render(<HomePostureView load={ready()} range="7d" onRange={onRange} onRetry={jest.fn()} />);
		expect(screen.getByRole("radio", { name: m.HOME_POSTURE_RANGE["7d"] }).getAttribute("aria-checked")).toBe("true");
		fireEvent.click(screen.getByRole("radio", { name: m.HOME_POSTURE_RANGE["30d"] }));
		expect(onRange).toHaveBeenCalledWith("30d");
	});

	it("links every funnel stage and prevented count to its list, and shows unknown as unknown", () => {
		render(<HomePostureView load={ready()} range="7d" onRange={jest.fn()} onRetry={jest.fn()} />);
		const observed = within(screen.getByTestId("funnel-stage-observed"));
		expect(observed.getByRole("link").getAttribute("href")).toBe("/telemetry/usage");
		expect(observed.getByRole("link").textContent).toBe("120.0k");
		expect(within(screen.getByTestId("funnel-stage-escalated")).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/alerts?status=open", "/alerts?status=open", "/alerts/findings"]);
		expect(within(screen.getByTestId("funnel-stage-triaged")).getByText(m.HOME_POSTURE_STAGE_SHARE(75))).toBeTruthy();
		expect(within(screen.getByTestId("prevented-sdk")).getByRole("link").getAttribute("href")).toBe("/security/events?layer=rasp");
		expect(within(screen.getByTestId("prevented-vp")).queryByRole("link")).toBeNull();
		expect(within(screen.getByTestId("prevented-vp")).getByText(m.HOME_POSTURE_UNKNOWN)).toBeTruthy();
		expect(screen.getAllByText(m.HOME_POSTURE_PARTS_UNAVAILABLE("host agents")).length).toBeGreaterThan(0);
	});

	it("says when nothing was observed", () => {
		const empty: WorkFunnel = { ...FUNNEL, observed: 0, events: { total: 0, rasp: 0, host: 0, edge: 0 }, detections: 0, triaged: 0, escalated: { total: 0, alerts: 0, findings: 0 }, prevented: { edge: 0, sdk: 0, virtualPatches: 0 }, unavailable: [] };
		render(<HomePostureView load={ready({ range: "7d", funnel: empty, scores: SCORES, health: HEALTH })} range="7d" onRange={jest.fn()} onRetry={jest.fn()} />);
		expect(screen.getByText(m.HOME_POSTURE_FUNNEL_EMPTY)).toBeTruthy();
	});

	it("opens a tile's breakdown and the risk score's explanation", () => {
		render(<HomePostureView load={ready()} range="7d" onRange={jest.fn()} onRetry={jest.fn()} />);
		expect(screen.queryByTestId("score-breakdown")).toBeNull();
		const coverageTile = within(screen.getByTestId("score-tile-coverage")).getByRole("button");
		fireEvent.click(coverageTile);
		expect(coverageTile.getAttribute("aria-expanded")).toBe("true");
		const breakdown = within(screen.getByTestId("score-breakdown"));
		expect(within(screen.getByTestId("coverage-layer-edge")).getByRole("link").textContent).toBe(m.HOME_POSTURE_LAYER_OF("edge", 1, 2));
		expect(within(screen.getByTestId("coverage-layer-host")).getByText(m.HOME_POSTURE_LAYER_SET_UP)).toBeTruthy();
		expect(breakdown.getByText(m.HOME_POSTURE_NO_BENCHMARK)).toBeTruthy();
		expect(breakdown.getByRole("link", { name: "shop" }).getAttribute("href")).toBe("/application-security/shop");

		fireEvent.click(within(screen.getByTestId("score-tile-risk")).getByRole("button"));
		expect(screen.getByText(m.HOME_POSTURE_BAND[SCORES.risk.band], { selector: "span.text-xs" })).toBeTruthy();
		expect(screen.queryByText(m.HOME_POSTURE_RISK_HELP_TITLE)).toBeNull();
		fireEvent.click(screen.getByText(m.HOME_POSTURE_RISK_HELP_TOGGLE));
		expect(screen.getByText(m.HOME_POSTURE_RISK_HELP_TITLE)).toBeTruthy();
		expect(within(screen.getByTestId("risk-part-cves")).getByRole("link").getAttribute("href")).toBe("/security/vulnerabilities");

		fireEvent.click(within(screen.getByTestId("score-tile-alerts")).getByRole("button"));
		expect(within(screen.getByTestId("score-breakdown")).getByRole("link", { name: m.HOME_POSTURE_OPEN_LIST(m.HOME_POSTURE_SEVERITY.critical, 1) }).getAttribute("href")).toBe("/alerts?status=open");
	});

	it("links each health count to its fleet list and hides kinds outside the role", () => {
		render(<HomePostureView load={ready()} range="7d" onRange={jest.fn()} onRetry={jest.fn()} />);
		const sdk = within(screen.getByTestId("health-sdk"));
		expect(sdk.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/waf-rasp", "/waf-rasp?view=not_reporting", "/waf-rasp?view=not_reporting"]);
		expect(within(screen.getByTestId("health-host")).queryAllByRole("link")).toHaveLength(0);
		expect(screen.queryByTestId("health-connectors")).toBeNull();
	});
});
