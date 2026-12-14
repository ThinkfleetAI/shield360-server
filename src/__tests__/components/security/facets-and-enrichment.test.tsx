/**
 * @jest-environment jsdom
 *
 * SHIELD: faceted list sidebar, inline enrichment links and Known CVEs by
 * fix: the sidebar's counts, clicks, "All", clear, loading and error states;
 * the links' new-tab and no-referrer attributes and that nothing renders for
 * a value that is no indicator; the By fix groups, their headline and the
 * per-app protection and verification state, and the empty state.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import FacetSidebar from "@/components/common/facet-sidebar";
import IndicatorLinks from "@/components/common/indicator-links";
import KnownCvesByFix from "@/components/(playground)/security/known-cves/by-fix";
import getMessage from "@/constants/messages";
import type { Exposure, ExposureAsset, LayerState } from "@/lib/security/patch-feed/exposure";

const m = getMessage();

describe("FacetSidebar", () => {
	const groups = [
		{ key: "severity", label: "Severity", total: 5, values: [{ value: "high", label: "High", count: 3 }, { value: "low", label: "Low", count: 2 }, { value: "info", label: "Info", count: 0 }] },
		{ key: "seen", label: "Seen", total: 5, selected: "24h", values: [{ value: "24h", label: "Last 24 hours", count: null }] },
	];

	it("shows counts and filters on a click; All clears the facet", () => {
		const onToggle = jest.fn();
		const onClear = jest.fn();
		const onClearAll = jest.fn();
		render(<FacetSidebar label="Narrow by" groups={groups} onToggle={onToggle} onClear={onClear} onClearAll={onClearAll} />);
		const severity = screen.getByRole("group", { name: "Severity" });
		fireEvent.click(within(severity).getByRole("button", { name: m.FACETS_VALUE_ARIA("Severity", "High", 3) }));
		expect(onToggle).toHaveBeenCalledWith("severity", "high");
		// A value with no rows cannot be picked.
		expect(within(severity).getByRole("button", { name: m.FACETS_VALUE_ARIA("Severity", "Info", 0) })).toBeDisabled();
		// An unknown count shows a dash and still filters.
		const seen = screen.getByRole("group", { name: "Seen" });
		expect(within(seen).getByRole("button", { name: m.FACETS_VALUE_ARIA("Seen", "Last 24 hours", null) })).toHaveAttribute("aria-pressed", "true");
		expect(within(seen).getByText("—")).toBeInTheDocument();
		fireEvent.click(within(seen).getByRole("button", { name: new RegExp(m.FACETS_ALL) }));
		expect(onClear).toHaveBeenCalledWith("seen");
		fireEvent.click(screen.getByRole("button", { name: m.FACETS_CLEAR }));
		expect(onClearAll).toHaveBeenCalled();
	});

	it("shows the loading and error states in place of the counts", () => {
		const { rerender } = render(<FacetSidebar label="Narrow by" groups={groups} onToggle={jest.fn()} onClear={jest.fn()} loading />);
		expect(screen.queryByRole("group", { name: "Severity" })).not.toBeInTheDocument();
		rerender(<FacetSidebar label="Narrow by" groups={groups} onToggle={jest.fn()} onClear={jest.fn()} error="Could not count" />);
		expect(screen.getByRole("status")).toHaveTextContent("Could not count");
	});

	it("folds a long facet behind Show all", () => {
		const values = Array.from({ length: 12 }, (_, i) => ({ value: `app${i}`, label: `app${i}`, count: 12 - i }));
		render(<FacetSidebar label="Narrow by" groups={[{ key: "app", label: "App", values }]} onToggle={jest.fn()} onClear={jest.fn()} />);
		expect(screen.queryByText("app11")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.FACETS_SHOW_ALL(12) }));
		expect(screen.getByText("app11")).toBeInTheDocument();
	});
});

describe("IndicatorLinks", () => {
	it("opens each lookup in a new tab without opener or referrer", () => {
		render(<IndicatorLinks value="8.8.8.8" />);
		const links = screen.getAllByRole("link");
		expect(links.map((l) => l.getAttribute("href"))).toEqual(["https://www.virustotal.com/gui/ip-address/8.8.8.8", "https://www.abuseipdb.com/check/8.8.8.8"]);
		for (const l of links) {
			expect(l).toHaveAttribute("target", "_blank");
			expect(l).toHaveAttribute("rel", "noopener noreferrer");
		}
		expect(links[0]).toHaveAccessibleName(m.ENRICH_LINK_ARIA(m.ENRICH_SOURCE_LABEL.virustotal, "8.8.8.8"));
	});

	it("renders nothing for a private address or a value that is no indicator", () => {
		const { container, rerender } = render(<IndicatorLinks value="10.1.2.3" />);
		expect(container).toBeEmptyDOMElement();
		rerender(<IndicatorLinks value="shop-api" />);
		expect(container).toBeEmptyDOMElement();
		rerender(<IndicatorLinks value="CVE-2021-44228" kinds={["ghsa"]} />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("KnownCvesByFix", () => {
	const OFF: LayerState = { available: false, reason: "no_patch", mode: "off", viaFlow: false };
	const asset = (over: Partial<ExposureAsset> = {}): ExposureAsset => ({
		kind: "app",
		name: "shop",
		ecosystem: "npm",
		package: "lodash",
		version: "4.17.15",
		fixed: "4.17.21",
		reportedFixed: null,
		firstSeen: "2026-11-01T00:00:00.000Z",
		lastSeen: "2026-11-20T00:00:00.000Z",
		status: "affected",
		edge: OFF,
		sdk: OFF,
		...over,
	});
	const exposure = (id: string, over: Partial<Exposure> = {}, assets = [asset()]): Exposure => ({
		advisory: id,
		aliases: [],
		title: `Title ${id}`,
		severity: "critical",
		ecosystem: "npm",
		packages: ["lodash"],
		ranges: [["0.0.0", "4.17.21"]],
		references: [],
		protections: { edge: [], sdk: [] },
		assets,
		resolved: false,
		firstSeen: "2026-11-01T00:00:00.000Z",
		lastSeen: "2026-11-20T00:00:00.000Z",
		origins: ["bundled"],
		osv: [],
		cvss: null,
		kev: null,
		epss: null,
		coverage: "upgrade",
		...over,
	});

	it("shows one line per upgrade and, opened, each CVE's protection and verification", () => {
		const onOpenCve = jest.fn();
		render(
			<KnownCvesByFix
				exposures={[
					exposure("CVE-2021-23337", { kev: { dateAdded: "2022-01-01" } }, [asset({ edge: { available: true, mode: "block", viaFlow: true } }), asset({ name: "api" })]),
					exposure("CVE-2020-8203"),
				]}
				verifications={[{ advisory: "CVE-2021-23337", asset: "shop", state: "verified" }]}
				onOpenCve={onOpenCve}
			/>
		);
		const group = screen.getByTestId("kcve-fix-group");
		const head = within(group).getByRole("button", { expanded: false });
		expect(head).toHaveTextContent(m.KCVE_FIX_UPGRADE("lodash", "4.17.21"));
		expect(head).toHaveTextContent(m.KCVE_FIX_CLEARS(2, 1, 2));
		fireEvent.click(head);
		const rows = screen.getAllByTestId("kcve-fix-cve-row");
		// The KEV CVE first, one row per app.
		expect(rows[0]).toHaveTextContent("CVE-2021-23337");
		expect(rows).toHaveLength(3);
		expect(within(rows[1]).getByText(m.KCVE_FIX_PROTECTION(m.KCVE_FIX_PROTECTION_LABEL.edge_patch, m.KCVE_MODE_LABEL.block))).toBeInTheDocument();
		expect(within(rows[1]).getByText(m.VPV_STATE_LABEL.verified)).toBeInTheDocument();
		expect(within(rows[0]).getByText(m.KCVE_FIX_UNPROTECTED)).toBeInTheDocument();
		// Enrichment links beside the id; the id opens the CVE in the By CVE view.
		expect(within(rows[0]).getByRole("link", { name: m.ENRICH_LINK_ARIA(m.ENRICH_SOURCE_LABEL.osv, "CVE-2021-23337") })).toHaveAttribute("href", "https://osv.dev/vulnerability/CVE-2021-23337");
		fireEvent.click(within(rows[0]).getByRole("button", { name: m.KCVE_FIX_OPEN_CVE("CVE-2021-23337") }));
		expect(onOpenCve).toHaveBeenCalledWith("CVE-2021-23337");
	});

	it("says so when nothing is open", () => {
		render(<KnownCvesByFix exposures={[exposure("CVE-1", { resolved: true })]} onOpenCve={jest.fn()} />);
		expect(screen.getByTestId("kcve-fix-empty")).toHaveTextContent(m.KCVE_FIX_EMPTY);
	});
});
