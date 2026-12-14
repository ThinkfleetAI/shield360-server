/**
 * @jest-environment jsdom
 *
 * SHIELD: virtual patching, OS layer — the Edge cell of an OS package's row
 * on Known CVEs names the Edge rule (a CVE signature) apart from the Edge
 * shield and containment: a workload with a pack gets the same monitor/off
 * actions as an app, a CVE without a pack says so, and a host is never
 * offered an Edge rule.
 */
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));

import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { OsEdgeRuleCell } from "@/components/(playground)/security/known-cves/known-cves";
import getMessage from "@/constants/messages";
import type { Exposure, ExposureAsset, LayerState } from "@/lib/security/patch-feed/exposure";

const m = getMessage();
const exposure = { advisory: "DEBIAN-CVE-2024-2961", protections: { edge: [{ id: "glibc-iconv-cn-ext", ruleIds: [88500001], messages: [] }], sdk: [] } } as unknown as Exposure;
const asset = (edge: LayerState, kind: ExposureAsset["kind"] = "workload"): ExposureAsset =>
	({ kind, name: kind === "host" ? "host:node-1" : "api", ecosystem: "debian:12", package: "glibc", version: "2.36-9+deb12u4", fixed: "2.36-9+deb12u7", status: "affected", edge, sdk: { available: false, mode: "off", viaFlow: false } }) as ExposureAsset;

it("labels the Edge rule and offers monitor on a workload behind Edge", () => {
	const onAct = jest.fn();
	render(<OsEdgeRuleCell asset={asset({ available: true, mode: "off", viaFlow: false })} exposure={exposure} canAct onAct={onAct} />);
	expect(screen.getByText(m.KCVE_OS_EDGE_RULE)).toHaveAttribute("title", m.KCVE_OS_EDGE_RULE_HINT);
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, m.KCVE_LAYER_LABEL.edge, "DEBIAN-CVE-2024-2961", "api") }));
	expect(onAct).toHaveBeenCalledWith(expect.objectContaining({ advisory: "DEBIAN-CVE-2024-2961", asset: "api", layer: "edge", mode: "monitor" }));
});

it("shows the mode and offers off for what this screen switched on", () => {
	render(<OsEdgeRuleCell asset={asset({ available: true, mode: "monitor", viaFlow: true })} exposure={exposure} canAct onAct={jest.fn()} />);
	expect(screen.getByText(m.KCVE_MODE_LABEL.monitor)).toBeInTheDocument();
	expect(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_OFF, m.KCVE_LAYER_LABEL.edge, "DEBIAN-CVE-2024-2961", "api") })).toBeInTheDocument();
});

it("is read only without permission", () => {
	render(<OsEdgeRuleCell asset={asset({ available: true, mode: "off", viaFlow: false })} exposure={exposure} canAct={false} onAct={jest.fn()} />);
	expect(screen.queryByRole("button")).toBeNull();
});

it("says when there is no Edge rule for the CVE, and when the workload is not behind Edge", () => {
	const { unmount } = render(<OsEdgeRuleCell asset={asset({ available: false, reason: "no_patch", mode: "off", viaFlow: false })} exposure={exposure} canAct onAct={jest.fn()} />);
	expect(screen.getByText(m.KCVE_OS_EDGE_RULE_NONE)).toBeInTheDocument();
	unmount();
	render(<OsEdgeRuleCell asset={asset({ available: false, reason: "not_behind_edge", mode: "off", viaFlow: false })} exposure={exposure} canAct onAct={jest.fn()} />);
	expect(screen.getByText(m.KCVE_LAYER_UNAVAILABLE.not_behind_edge)).toBeInTheDocument();
});

it("never offers an Edge rule on a host", () => {
	render(<OsEdgeRuleCell asset={asset({ available: false, reason: "not_behind_edge", mode: "off", viaFlow: false }, "host")} exposure={exposure} canAct onAct={jest.fn()} />);
	expect(screen.getByText(m.KCVE_OS_EDGE_RULE_HOST)).toBeInTheDocument();
	expect(screen.queryByRole("button")).toBeNull();
});

it("names the three OS layers apart", () => {
	expect(m.KCVE_OS_SHIELD_LABEL.shielded.startsWith("Edge shield")).toBe(true);
	expect(m.KCVE_CONTAINMENT).toContain("controller");
	expect(m.KCVE_OS_LAYERS_LEGEND).toEqual(expect.stringContaining(m.KCVE_OS_EDGE_RULE));
});
