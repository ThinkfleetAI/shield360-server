/**
 * @jest-environment jsdom
 *
 * SHIELD: protection setup — the checklist shows progress and only the next
 * step's help, links to where each step is done, and folds to one line once
 * everything is done.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { RaspSetupChecklist, WafSetupChecklist } from "@/components/(playground)/waf-rasp/setup-checklist";
import getMessage from "@/constants/messages";
import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import type { ProtectionApp, ProtectionOverview } from "@/lib/security/protection/shared";

const m = getMessage();
const overview = (apps: Partial<ProtectionApp>[]): ProtectionOverview => ({
	apps: apps.map((a) => ({ app: "shop", overall: "monitor", waf: null, rasp: null, blocked24h: 0, wouldBlock24h: 0, ...a })),
	totals: { protected: 0, monitor: 0, block: 0, notReporting: 0, unprotected: 0, blocks24h: 0 },
	unenrolled: [],
	restricted: [],
	unavailable: [],
	activityRead: true,
	generatedAt: "2026-11-16T00:00:00Z",
});
const route = (mode: "monitor" | "block") => ({ effective: mode, source: null, apply: null, lastReported: null, routes: [{ route: "shop", mode, source: "environment" as const, apply: "applied" as const, lastReported: null }] });
const rasp = (effective: "monitor" | "block") => ({ status: "monitor" as never, effective, source: null, apply: "applied" as const, lastReported: null });

describe("the WAF setup checklist", () => {
	it("starts at installing Edge, with its links", () => {
		render(<WafSetupChecklist protection={overview([])} instances={[]} />);
		const list = screen.getByRole("region", { name: m.WAF_SETUP_TITLE });
		expect(within(list).getByText(m.PROTECTION_SETUP_PROGRESS(0, 3))).toBeInTheDocument();
		expect(within(list).getByText(m.WAF_SETUP_INSTALL_HINT)).toBeInTheDocument();
		expect(within(list).getByRole("link", { name: m.WAF_RASP_STEP_EDGE_LINK })).toHaveAttribute("href", "/security/waf/edge");
		// Only the next step's help is shown.
		expect(within(list).queryByText(m.WAF_SETUP_BLOCK_HINT)).not.toBeInTheDocument();
	});

	it("points at the firewall settings once Edge reports in monitor", () => {
		render(<WafSetupChecklist protection={overview([{ waf: route("monitor") }])} instances={[{ status: "active" } as EdgeInstanceRow]} />);
		expect(screen.getByText(m.PROTECTION_SETUP_PROGRESS(2, 3))).toBeInTheDocument();
		expect(screen.getByRole("link", { name: m.WAF_SETUP_BLOCK_LINK })).toHaveAttribute("href", "/security/rules?tab=settings&section=waf&wafTab=defaults");
	});

	it("folds to one line when every step is done, and opens again", () => {
		render(<WafSetupChecklist protection={overview([{ waf: route("block") }])} instances={[{ status: "active" } as EdgeInstanceRow]} />);
		expect(screen.getByText(m.WAF_SETUP_COMPLETE)).toBeInTheDocument();
		expect(screen.queryByText(new RegExp(m.WAF_SETUP_INSTALL))).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.PROTECTION_SETUP_SHOW_STEPS }));
		expect(screen.getByText(new RegExp(m.WAF_SETUP_INSTALL))).toBeInTheDocument();
	});

	it("shows nothing until something has loaded", () => {
		const { container } = render(<WafSetupChecklist protection={null} instances={null} />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("the RASP setup checklist", () => {
	it("starts at adding the SDK", () => {
		render(<RaspSetupChecklist protection={overview([])} />);
		expect(screen.getByRole("link", { name: m.WAF_RASP_STEP_RASP_CONNECT })).toHaveAttribute("href", "/connect");
	});

	it("offers to block from Attacks, or to switch the app monitor let the most through", () => {
		render(<RaspSetupChecklist protection={overview([{ app: "orders", rasp: rasp("monitor"), wouldBlock24h: 4 }])} />);
		expect(screen.getByRole("link", { name: m.RASP_SETUP_BLOCK_ATTACKS })).toHaveAttribute("href", "/security/rasp?decision=monitored");
		expect(screen.getByRole("link", { name: m.RASP_SETUP_BLOCK_APP("orders") })).toHaveAttribute("href", "/security/rules?tab=settings&section=rasp&app=orders");
	});

	it("says a step cannot be seen instead of calling it to do", () => {
		render(<RaspSetupChecklist protection={{ ...overview([]), restricted: ["runtime"] }} />);
		expect(screen.getAllByText(m.PROTECTION_SETUP_UNKNOWN).length).toBeGreaterThan(0);
		expect(screen.getByText(m.PROTECTION_SETUP_PROGRESS(0, 3))).toBeInTheDocument();
	});
});
