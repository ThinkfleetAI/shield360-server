/**
 * @jest-environment jsdom
 *
 * SHIELD: virtual patching, OS layer — the OS layer cell on Known CVEs: the
 * host or workload, whether Edge shields it (said as coverage, never as a
 * patch), what containment does and what block actually does on its
 * controller's kernel, Protect in monitor first and block as a confirmed
 * second step, off only for what was switched on here, the read-only state,
 * and the events panel's loading, empty, error and allow states.
 */
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import OsLayerCell, { CONTAINMENT_API } from "@/components/(playground)/security/known-cves/os-layer-cell";
import getMessage from "@/constants/messages";
import type { OsLayer } from "@/lib/security/os-layer/os-layer";
import type { Exposure, ExposureAsset } from "@/lib/security/patch-feed/exposure";

const m = getMessage();

const os = (over: Partial<OsLayer["containment"]> = {}, shield: OsLayer["shield"] = { state: "shielded", surface: "tls" }): OsLayer => ({
	target: "workload",
	shield,
	containment: { available: true, mode: "off", viaFlow: false, learning: false, learnUntil: null, enforcement: "unknown", reportedAt: null, ...over },
});
const asset = (layer: OsLayer): ExposureAsset =>
	({ kind: "workload", name: "api", ecosystem: "debian:12", package: "openssl", version: "3.0.11-1", fixed: "3.0.15-1", reportedFixed: null, firstSeen: "", lastSeen: "", status: "affected", edge: { available: false, mode: "off", viaFlow: false }, sdk: { available: false, mode: "off", viaFlow: false }, os: layer }) as ExposureAsset;
const exposure = { advisory: "CVE-2026-0001" } as Exposure;

const fetchMock = jest.fn();
beforeEach(() => {
	fetchMock.mockReset();
	(global as unknown as { fetch: jest.Mock }).fetch = fetchMock;
});

const renderCell = (layer: OsLayer, canAct = true, onChanged = jest.fn()) => {
	render(<OsLayerCell exposure={exposure} asset={asset(layer)} canAct={canAct} commentMode="off" onChanged={onChanged} />);
	return onChanged;
};

it("says Edge shields it as coverage, and offers monitor only while off", () => {
	renderCell(os());
	expect(screen.getByText(m.KCVE_OS_SHIELD_LABEL.shielded)).toHaveAttribute("title", m.KCVE_OS_SHIELD_HINT.tls);
	expect(screen.getByText(m.KCVE_OS_TARGET_LABEL.workload)).toBeInTheDocument();
	expect(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, m.KCVE_CONTAINMENT, "CVE-2026-0001", "api") })).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_BLOCK, m.KCVE_CONTAINMENT, "CVE-2026-0001", "api") })).toBeNull();
});

it("switches on in monitor after a confirmation and reloads", async () => {
	fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { mode: "monitor" } }) });
	const onChanged = renderCell(os());
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, m.KCVE_CONTAINMENT, "CVE-2026-0001", "api") }));
	expect(screen.getByText(m.KCVE_CONTAINMENT_MONITOR_HINT)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONFIRM }));
	await waitFor(() => expect(onChanged).toHaveBeenCalled());
	const [url, init] = fetchMock.mock.calls[0];
	expect(url).toBe(CONTAINMENT_API);
	expect(JSON.parse(init.body)).toEqual({ advisory: "CVE-2026-0001", asset: "api", mode: "monitor" });
});

it("makes block a confirmed second step and says what block does on this kernel", async () => {
	fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) });
	renderCell(os({ mode: "monitor", viaFlow: true, learning: true, learnUntil: "2026-11-25T12:00:00.000Z", enforcement: "kill" }));
	expect(screen.getByText(m.KCVE_CONTAINMENT_ENFORCEMENT.kill)).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_VIA_FLOW)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_BLOCK, m.KCVE_CONTAINMENT, "CVE-2026-0001", "api") }));
	expect(screen.getByText(m.KCVE_CONTAINMENT_BLOCK_WARNING)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONFIRM_BLOCK }));
	await waitFor(() => expect(fetchMock).toHaveBeenCalled());
	expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ mode: "block", confirmBlock: true });
});

it("shows the server's refusal", async () => {
	fetchMock.mockResolvedValue({ ok: false, json: async () => ({ err: m.KCVE_CONTAINMENT_REFUSALS.monitor_first }) });
	renderCell(os({ mode: "monitor" }));
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_BLOCK, m.KCVE_CONTAINMENT, "CVE-2026-0001", "api") }));
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONFIRM_BLOCK }));
	expect(await screen.findByText(m.KCVE_CONTAINMENT_REFUSALS.monitor_first)).toBeInTheDocument();
});

it("is read only without permission, and unknown when containment could not be read", () => {
	renderCell(os({ available: false, reason: "unknown" }, { state: "behind_edge_unknown", surface: "http" }), false);
	expect(screen.getByText(m.KCVE_CONTAINMENT_UNAVAILABLE)).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_OS_SHIELD_LABEL.behind_edge_unknown)).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, m.KCVE_CONTAINMENT, "CVE-2026-0001", "api") })).toBeNull();
});

it("opens the events panel: loading, error with retry, then events with allow", async () => {
	fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
	renderCell(os({ mode: "monitor" }));
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONTAINMENT_EVENTS_SHOW }));
	expect(screen.getByText(m.KCVE_CONTAINMENT_LOADING)).toBeInTheDocument();
	expect(await screen.findByText(m.KCVE_CONTAINMENT_READ_FAILED)).toBeInTheDocument();
	const detail = {
		target: "api",
		policy: { mode: "monitor", learnUntil: null, learningHours: 24, allow: { exec: [], write: [], hosts: [], protectedPaths: [] }, learned: { exec: ["/usr/bin/node"], write: [], hosts: [] }, reported: {}, reportedAt: null },
		events: [{ at: "2026-11-24 10:00:00.000", kind: "exec", action: "reported", mechanism: "proc_connector", exe: "/bin/sh", parentExe: "/usr/bin/node", args: "-c *", path: "", dst: "", count: 2 }],
		eventsDays: 7,
		canManage: true,
	};
	fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: detail }) });
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_RETRY }));
	expect(await screen.findByText("/bin/sh")).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_CONTAINMENT_LEARNED(1, 0, 0))).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONTAINMENT_ALLOW_ARIA("/bin/sh") }));
	await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true));
	const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH")!;
	expect(JSON.parse(patch[1].body)).toMatchObject({ target: "api", exec: ["/bin/sh"], learningHours: 24 });
});

it("says when there are no events", async () => {
	fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { target: "api", policy: null, events: [], eventsDays: 7, canManage: false } }) });
	renderCell(os({ mode: "monitor" }), false);
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONTAINMENT_EVENTS_SHOW }));
	expect(await screen.findByText(m.KCVE_CONTAINMENT_EVENTS_EMPTY(7))).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: m.KCVE_CONTAINMENT_SAVE })).toBeNull();
});
