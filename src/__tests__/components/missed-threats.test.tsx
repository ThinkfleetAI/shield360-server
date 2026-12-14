/**
 * @jest-environment jsdom
 *
 * SHIELD: AI Defense — the Missed threats page: each finding as a plain
 * sentence with its evidence and one next action, what could not be checked,
 * the empty and error states, and the per-environment thresholds (read-only
 * without the permission; a value outside its range explained and never sent;
 * a save sent once).
 */
import * as React from "react";

type Reply = { data?: unknown; err?: string };
const mockReplies: Record<string, Reply> = {};
const mockCalls: { requestType: string; url: string; body?: string }[] = [];
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: function useMockFetch() {
		const R = jest.requireActual("react") as typeof React;
		const [state, setState] = R.useState<{ data: unknown; error: string | null; isLoading: boolean }>({ data: null, error: null, isLoading: false });
		const fireRequest = R.useCallback(async (opts: { requestType: string; url: string; body?: string; responseDataKey?: string; successCb?: (r: unknown) => void; failureCb?: (e?: string) => void }) => {
			mockCalls.push({ requestType: opts.requestType, url: opts.url, body: opts.body });
			const reply = mockReplies[`${opts.requestType} ${opts.url}`] ?? { err: "no reply" };
			if (reply.err) {
				setState((s) => ({ ...s, error: reply.err!, isLoading: false }));
				opts.failureCb?.(reply.err);
				return;
			}
			const data = opts.responseDataKey ? (reply.data as Record<string, unknown>)[opts.responseDataKey] : reply.data;
			setState({ data, error: null, isLoading: false });
			opts.successCb?.(data);
		}, []);
		return { ...state, fireRequest };
	},
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import MissedThreats from "@/components/(playground)/security/missed-threats/missed-threats";
import * as m from "@/constants/messages/en";
import { DEFAULT_THRESHOLDS } from "@/lib/security/missed-threats/settings";
import type { MissedFinding } from "@/lib/security/missed-threats/types";

const finding = (over: Partial<MissedFinding> = {}): MissedFinding => ({
	fingerprint: "missed:credential_stuffing:abc",
	detector: "credential_stuffing",
	severity: "critical",
	headline: "shop: 1,200 failed sign-ins on /login from 140 networks.",
	why: "Each network failed only about 8 times.",
	nextStep: "Turn on a challenge for this sign-in route.",
	app: "shop",
	subject: "/login",
	evidence: [
		{ label: "Failed sign-ins", value: 1200 },
		{ label: "Networks", value: 140 },
	],
	evidenceHref: "/security/traces?services=shop",
	window: { start: "2026-11-20T06:00:00.000Z", end: "2026-11-20T12:00:00.000Z" },
	...over,
});
const FINDINGS = "GET /api/security/missed-threats";
const SETTINGS = "GET /api/security/missed-threats/settings";
const SAVE = "PUT /api/security/missed-threats/settings";

beforeEach(() => {
	for (const k of Object.keys(mockReplies)) delete mockReplies[k];
	mockCalls.length = 0;
	(toast.success as jest.Mock).mockReset();
	mockReplies[SETTINGS] = { data: { thresholds: DEFAULT_THRESHOLDS, canManage: true, updatedAt: null } };
});

describe("findings", () => {
	it("shows each finding's sentence, evidence and one next action, and what could not be checked", async () => {
		mockReplies[FINDINGS] = { data: { data: { scannedAt: "2026-11-20T12:00:00.000Z", headline: "2 things people would likely miss.", findings: [finding(), finding({ fingerprint: "f2", severity: "info", detector: "new_endpoint", headline: "shop started serving /debug.", evidence: [] })], unavailable: [{ detector: "route_drift", reason: "timeout" }] } } };
		render(<MissedThreats />);
		expect(await screen.findByText("2 things people would likely miss.")).toBeTruthy();
		const items = screen.getAllByRole("listitem");
		expect(items).toHaveLength(2);
		const first = within(items[0]);
		expect(first.getByText(m.MT_SEVERITY.critical)).toBeTruthy();
		expect(first.getByText(finding().headline)).toBeTruthy();
		expect(first.getByText(finding().why)).toBeTruthy();
		expect(first.getByText("1,200")).toBeTruthy();
		expect(first.getByText(finding().nextStep)).toBeTruthy();
		expect(first.getByText(m.MT_OPEN_EVIDENCE).closest("a")?.getAttribute("href")).toBe("/security/traces?services=shop");
		expect(first.getAllByRole("link")).toHaveLength(1);
		expect(screen.getByRole("status").textContent).toBe(m.MT_UNAVAILABLE(m.MISSED_DETECTOR_LABELS.route_drift, m.MISSED_UNAVAILABLE.timeout));
	});

	it("empty: says nothing was found, or that the detectors have not run yet", async () => {
		mockReplies[FINDINGS] = { data: { data: { scannedAt: "2026-11-20T12:00:00.000Z", headline: "x", findings: [], unavailable: [] } } };
		const { unmount } = render(<MissedThreats />);
		expect(await screen.findByText(m.MT_EMPTY)).toBeTruthy();
		unmount();
		mockReplies[FINDINGS] = { data: { data: { scannedAt: null, headline: "y", findings: [], unavailable: [] } } };
		render(<MissedThreats />);
		expect(await screen.findAllByText(m.MISSED_HEADLINE_NOT_YET)).toHaveLength(1);
	});

	it("error: says it could not load and retries", async () => {
		mockReplies[FINDINGS] = { err: "boom" };
		render(<MissedThreats />);
		fireEvent.click(await screen.findByText(m.MT_RETRY));
		expect(mockCalls.filter((c) => `${c.requestType} ${c.url}` === FINDINGS)).toHaveLength(2);
		expect(screen.getByText(m.MT_LOAD_FAILED)).toBeTruthy();
	});
});

describe("thresholds", () => {
	beforeEach(() => {
		mockReplies[FINDINGS] = { data: { data: { scannedAt: null, headline: "", findings: [], unavailable: [] } } };
	});

	it("saves the changed value once, bytes in MB converted back", async () => {
		mockReplies[SAVE] = { data: { thresholds: DEFAULT_THRESHOLDS, canManage: true, updatedAt: "now" } };
		render(<MissedThreats />);
		const input = (await screen.findByLabelText(m.MT_FIELD_LABELS.minErrors)) as HTMLInputElement;
		fireEvent.change(input, { target: { value: "50" } });
		fireEvent.click(screen.getByText(m.MT_SAVE));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith(m.MT_SAVED));
		const saves = mockCalls.filter((c) => `${c.requestType} ${c.url}` === SAVE);
		expect(saves).toHaveLength(1);
		const body = JSON.parse(saves[0].body!);
		expect(body.thresholds.route_drift.minErrors).toBe(50);
		expect(body.thresholds.gradual_exfiltration.minBytes).toBe(DEFAULT_THRESHOLDS.gradual_exfiltration.minBytes);
		expect((screen.getByLabelText(m.MT_FIELD_LABELS.minBytes) as HTMLInputElement).value).toBe("100");
	});

	it("a value outside its range is explained and never sent", async () => {
		render(<MissedThreats />);
		fireEvent.change(await screen.findByLabelText(m.MT_FIELD_LABELS.minErrors), { target: { value: "0" } });
		fireEvent.click(screen.getByText(m.MT_SAVE));
		expect(screen.getByRole("alert").textContent).toBe(m.MT_INVALID("route_drift.minErrors"));
		expect(mockCalls.some((c) => c.requestType === "PUT")).toBe(false);
	});

	it("is read-only without the permission to change it", async () => {
		mockReplies[SETTINGS] = { data: { thresholds: DEFAULT_THRESHOLDS, canManage: false, updatedAt: null } };
		render(<MissedThreats />);
		expect(await screen.findByText(m.MT_SETTINGS_READ_ONLY)).toBeTruthy();
		expect(((await screen.findByLabelText(m.MT_FIELD_LABELS.minErrors)) as HTMLInputElement).disabled).toBe(true);
		expect(screen.queryByText(m.MT_SAVE)).toBeNull();
	});
});
