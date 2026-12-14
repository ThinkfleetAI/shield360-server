/**
 * @jest-environment jsdom
 *
 * SHIELD: Edge instances page — the Instances tab: one card per deployment,
 * old instances folded away, "Clear old instances" behind a confirmation, and
 * the loading, empty, error and disabled states.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import getMessage from "@/constants/messages";
import type { EdgeInstanceRow } from "@/lib/platform/edge/store";

type Fetch = { data: unknown; error: unknown; isLoading: boolean; fireRequest: jest.Mock };
const fresh = (): Fetch => ({ data: null, error: null, isLoading: false, fireRequest: jest.fn() });
let list = fresh();
let revoke = fresh();
let clear = fresh();
let call = 0;
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => [list, revoke, clear][call++ % 3] }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import EdgeInstanceGroups from "@/components/(playground)/collector/edge-instance-groups";

const m = getMessage();
const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
let seq = 0;
const row = (over: Partial<EdgeInstanceRow>): EdgeInstanceRow => ({
	id: `inst_${++seq}`,
	deviceId: `d${seq}`,
	name: "edge-prod",
	version: "1.4.0",
	health: "ok",
	policyVersion: "",
	routes: Array.from({ length: 21 }, (_, n) => ({ name: `r${String(n).padStart(2, "0")}`, ai: false })),
	counters: { requests: 10, blocked: 1 },
	enrolledAt: ago(40 * 24 * HOUR),
	lastSeenAt: ago(60_000),
	revokedAt: null,
	status: "active",
	...over,
});

beforeEach(() => {
	list = fresh();
	revoke = fresh();
	clear = fresh();
	call = 0;
});

const renderTab = (props: Partial<Parameters<typeof EdgeInstanceGroups>[0]> = {}) => render(<EdgeInstanceGroups reloadKey="k" disabled={false} {...props} />);

describe("EdgeInstanceGroups", () => {
	it("shows one card per deployment with its running count, routes once and old instances folded", () => {
		list.data = {
			instances: [row({}), row({}), ...Array.from({ length: 30 }, (_, n) => row({ status: "stale", lastSeenAt: ago((30 + n) * HOUR) })), row({ status: "revoked", revokedAt: ago(HOUR) })],
		};
		renderTab();
		const cards = screen.getAllByRole("listitem").filter((li) => li.className.includes("rounded-lg border"));
		expect(cards).toHaveLength(1);
		const card = within(cards[0]);
		expect(card.getByText("edge-prod")).toBeInTheDocument();
		expect(card.getByText(m.EDGE_GROUP_RUNNING(2, 2))).toBeInTheDocument();
		expect(card.getByText(m.EDGE_GROUP_ROUTES(21))).toBeInTheDocument();
		// Eight route chips and a "+13 more".
		expect(card.getByRole("button", { name: m.EDGE_GROUP_ROUTES_MORE(13) })).toBeInTheDocument();
		expect(card.queryByText("r20")).not.toBeInTheDocument();
		fireEvent.click(card.getByRole("button", { name: m.EDGE_GROUP_ROUTES_MORE(13) }));
		expect(card.getByText("r20")).toBeInTheDocument();
		// Pods and old instances stay folded until asked for.
		expect(card.queryAllByRole("button", { name: m.EDGE_REVOKE })).toHaveLength(0);
		fireEvent.click(card.getByRole("button", { name: m.EDGE_GROUP_SHOW_PODS(2) }));
		expect(card.getAllByRole("button", { name: m.EDGE_REVOKE })).toHaveLength(2);
		const oldToggle = card.getByRole("button", { name: m.EDGE_GROUP_OLD(31) });
		expect(oldToggle).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(oldToggle);
		// 30 stale ones can be revoked; the revoked one cannot.
		expect(card.getAllByRole("button", { name: m.EDGE_REVOKE })).toHaveLength(32);
		expect(screen.getByText(m.EDGE_CLEAR_OLD_COUNT(30, 24))).toBeInTheDocument();
	});

	it("clears old instances only after the confirmation, scoped by the route", () => {
		list.data = { instances: [row({}), row({ status: "stale", lastSeenAt: ago(48 * HOUR) })] };
		renderTab();
		fireEvent.click(screen.getByRole("button", { name: m.EDGE_CLEAR_OLD }));
		expect(clear.fireRequest).not.toHaveBeenCalled();
		const dialog = screen.getByRole("alertdialog");
		expect(within(dialog).getByText(m.EDGE_CLEAR_OLD_CONFIRM_BODY(1, 24))).toBeInTheDocument();
		fireEvent.click(within(dialog).getByRole("button", { name: m.EDGE_CLEAR_OLD }));
		expect(clear.fireRequest).toHaveBeenCalledWith(expect.objectContaining({ requestType: "DELETE", url: "/api/edge/instances?olderThanHours=24" }));
	});

	it("disables clearing when nothing is old enough", () => {
		list.data = { instances: [row({}), row({ status: "stale", lastSeenAt: ago(2 * HOUR) })] };
		renderTab();
		expect(screen.getByRole("button", { name: m.EDGE_CLEAR_OLD })).toBeDisabled();
		expect(screen.getByText(m.EDGE_CLEAR_OLD_NONE(24))).toBeInTheDocument();
	});

	it("shows loading, then an error with retry, then the empty state", () => {
		list.isLoading = true;
		const { unmount } = renderTab();
		expect(screen.getByTestId("edge-groups-loading")).toBeInTheDocument();
		unmount();

		list = { ...fresh(), error: "boom" };
		call = 0;
		const second = renderTab();
		fireEvent.click(screen.getByRole("button", { name: m.EDGE_RETRY }));
		expect(list.fireRequest).toHaveBeenCalledTimes(2);
		second.unmount();

		list = { ...fresh(), data: { instances: [] } };
		call = 0;
		const onInstall = jest.fn();
		renderTab({ onInstall });
		expect(screen.getByText(m.EDGE_GROUPS_EMPTY)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.EDGE_GROUPS_GO_INSTALL }));
		expect(onInstall).toHaveBeenCalled();
	});

	it("loads nothing and offers no change when disabled", () => {
		renderTab({ disabled: true });
		expect(screen.getByText(m.EDGE_DISABLED_NOTICE)).toBeInTheDocument();
		expect(list.fireRequest).not.toHaveBeenCalled();
	});
});
