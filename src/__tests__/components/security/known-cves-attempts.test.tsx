/**
 * @jest-environment jsdom
 *
 * SHIELD: virtual patching — effectiveness on Known CVEs: a protected row
 * shows its attempts over 7 and 30 days (blocked and monitored) per layer,
 * SDK class counts labeled "class", and links to the events; an unprotected
 * row shows nothing; no counts yet and unreadable counts say so.
 */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import AttemptsCell, { attemptsHref } from "@/components/(playground)/security/known-cves/attempts";
import getMessage from "@/constants/messages";
import type { AttemptsView } from "@/lib/security/patch-feed/effectiveness";

const m = getMessage();
const on = { available: true, mode: "monitor", viaFlow: true };
const off = { available: true, mode: "off", viaFlow: false };
const EXPOSURE = { advisory: "CVE-2025-29927", protections: { edge: [{ id: "next-mw", ruleIds: [88000001], messages: [] }], sdk: [] } } as never;
const asset = (edge = on, sdk = off, cls = off) => ({ name: "shop", edge, sdk, generic: { sdk: cls, edge: off } }) as never;
const VIEW: AttemptsView = {
	through: "2026-11-25",
	rows: [
		{ advisory: "CVE-2025-29927", asset: "shop", layer: "edge", basis: "rule", d7: { monitored: 2, blocked: 5, peakClients: 3 }, d30: { monitored: 12, blocked: 40, peakClients: 9 }, lastDay: "2026-11-25" },
		{ advisory: "CVE-2025-29927", asset: "shop", layer: "sdk_class", basis: "class", d7: { monitored: 1, blocked: 0, peakClients: null }, d30: { monitored: 1, blocked: 0, peakClients: null }, lastDay: "2026-11-24" },
		{ advisory: "CVE-2025-29927", asset: "other", layer: "edge", basis: "rule", d7: { monitored: 7, blocked: 7, peakClients: 1 }, d30: { monitored: 7, blocked: 7, peakClients: 1 }, lastDay: "2026-11-24" },
	],
};

it("shows 7- and 30-day attempts per layer, the class label, clients and links to the events", () => {
	render(<AttemptsCell attempts={VIEW} exposure={EXPOSURE} asset={asset(on, off, on)} />);
	expect(screen.getByText(m.KCVE_ATTEMPTS_TITLE)).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_ATTEMPTS_COUNTS(7, 5, 2))).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_ATTEMPTS_COUNTS(30, 40, 12))).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_ATTEMPTS_CLIENTS(9))).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_ATTEMPTS_CLASS)).toHaveAttribute("title", m.KCVE_ATTEMPTS_CLASS_HINT);
	expect(screen.queryByText(m.KCVE_ATTEMPTS_COUNTS(7, 7, 7))).not.toBeInTheDocument();
	const links = screen.getAllByRole("link", { name: m.KCVE_ATTEMPTS_EVENTS }).map((a) => a.getAttribute("href"));
	expect(links[0]).toBe("/detections/runtime?source=waf&app=shop&rule=88000001&window=30d");
	expect(links[1]).toBe("/compliance/rasp-decisions?app=shop");
});

it("shows nothing on a row no protection was switched on for", () => {
	const { container } = render(<AttemptsCell attempts={VIEW} exposure={EXPOSURE} asset={asset(off, off, off)} />);
	expect(container).toBeEmptyDOMElement();
});

it("says when nothing was counted yet, and when the counts cannot be read", () => {
	const { rerender } = render(<AttemptsCell attempts={{ rows: [], through: "2026-11-25" }} exposure={EXPOSURE} asset={asset()} />);
	expect(screen.getByText(m.KCVE_ATTEMPTS_NONE)).toBeInTheDocument();
	rerender(<AttemptsCell attempts={null} exposure={EXPOSURE} asset={asset()} />);
	expect(screen.getByText(m.KCVE_ATTEMPTS_UNAVAILABLE)).toBeInTheDocument();
});

it("links an Edge row without rule ids to the app's WAF events", () => {
	expect(attemptsHref({ layer: "edge", asset: "a b" }, { protections: { edge: [], sdk: [] } } as never)).toBe("/detections/runtime?source=waf&app=a+b&window=30d");
});
