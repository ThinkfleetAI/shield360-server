/**
 * @jest-environment jsdom
 *
 * SHIELD: Costs → Budgets → Limits set in vendors: the limits with where each
 * comes from and spend against it (closest to the limit first), the last
 * change ($500 → $750), search and the vendor filter, the change history, and
 * the empty, failed and forbidden states.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import VendorLimitsPanel from "@/components/(playground)/costs/vendor-limits";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();

type Reply = { status: number; body: unknown };
let reply: Reply | (() => Reply);

const limit = (over: Record<string, unknown>) => ({
	id: "l1",
	connectorId: "spend:claude",
	source: "claude_enterprise",
	vendor: "Claude Enterprise spend limits",
	scopeType: "user",
	subject: "jane@acme.example",
	subjectName: "Jane Smith",
	amount: 750,
	currency: "USD",
	period: "monthly",
	origin: "user",
	originDetail: null,
	spent: 300,
	percent: 40,
	resetsAt: null,
	firstSeenAt: "2026-10-01T00:00:00Z",
	changedAt: "2026-10-14T12:00:00Z",
	syncedAt: "2026-10-15T00:00:00Z",
	lastChange: null,
	...over,
});

const DATA = {
	limits: [
		limit({ lastChange: { kind: "changed", amountBefore: 500, amountAfter: 750, detectedAt: "2026-10-14T12:00:00Z" } }),
		limit({ id: "l2", subject: "bo@acme.example", subjectName: "Bo", amount: 500, origin: "seat_tier", originDetail: "enterprise_standard", spent: 450, percent: 90 }),
		limit({ id: "l3", vendor: "Cursor", source: "cursor", subject: "cy@acme.example", subjectName: null, amount: null, origin: "team", spent: null, percent: null }),
	],
	changes: [
		{
			id: "c1",
			limitId: "l1",
			vendor: "Claude Enterprise spend limits",
			scopeType: "user",
			subject: "jane@acme.example",
			subjectName: "Jane Smith",
			currency: "USD",
			kind: "changed",
			amountBefore: 500,
			amountAfter: 750,
			originBefore: "seat_tier",
			originAfter: "user",
			previousSyncAt: "2026-10-14T06:00:00Z",
			detectedAt: "2026-10-14T12:00:00Z",
		},
	],
	changeDays: 90,
};

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	reply = { status: 200, body: { data: DATA } };
	global.fetch = jest.fn(async () => {
		const r = typeof reply === "function" ? reply() : reply;
		return { ok: r.status < 400, status: r.status, json: async () => r.body } as Response;
	}) as unknown as typeof fetch;
});

describe("Limits set in vendors", () => {
	it("lists each limit with where it comes from and spend against it, closest to the limit first", async () => {
		render(<VendorLimitsPanel />);
		const rows = await screen.findAllByRole("listitem");
		const people = rows.slice(0, 3).map((r) => r.textContent || "");
		expect(people[0]).toMatch(/Bo · bo@acme\.example/);
		expect(people[0]).toMatch(/Seat tier · enterprise_standard/);
		expect(people[0]).toMatch(/\$450\.00 of \$500\.00 \(90%\) this period/);
		expect(people[1]).toMatch(/Jane Smith/);
		expect(people[1]).toMatch(/Set for them/);
		expect(people[1]).toMatch(/\$500\.00 → \$750\.00/);
		expect(people[2]).toMatch(/No limit/);
		expect(people[2]).toMatch(new RegExp(m.VENDOR_LIMITS_SPENT_UNKNOWN.replace(/\./g, "\\.")));
	});

	it("searches people and filters by vendor", async () => {
		render(<VendorLimitsPanel />);
		await screen.findAllByText(/Jane Smith · jane@acme\.example/);
		fireEvent.change(screen.getByLabelText(m.VENDOR_LIMITS_SEARCH), { target: { value: "jane" } });
		expect(screen.queryByText(/bo@acme\.example/)).toBeNull();
		expect(screen.getByText(m.VENDOR_LIMITS_COUNT(1, 3))).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.VENDOR_LIMITS_SEARCH), { target: { value: "" } });
		fireEvent.change(screen.getByLabelText(m.VENDOR_LIMITS_VENDOR_FILTER), { target: { value: "Cursor" } });
		expect(screen.getByText(/cy@acme\.example/)).toBeTruthy();
		expect(screen.getByText(m.VENDOR_LIMITS_COUNT(1, 3))).toBeTruthy();
	});

	it("lists each change with the window it happened in", async () => {
		render(<VendorLimitsPanel />);
		const summary = await screen.findByText(m.VENDOR_LIMITS_CHANGES_TITLE(1, 90));
		const history = summary.closest("details") as HTMLElement;
		expect(within(history).getByText(/Changed in the vendor between/)).toBeTruthy();
		expect(within(history).getByText(/Set for them/)).toBeTruthy();
	});

	it("invites connecting a vendor when there are no limits", async () => {
		reply = { status: 200, body: { data: { limits: [], changes: [], changeDays: 90 } } };
		render(<VendorLimitsPanel />);
		expect(await screen.findByText(m.VENDOR_LIMITS_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.VENDOR_LIMITS_CONNECT).getAttribute("href")).toBe("/connectors");
		expect(screen.getByText(m.VENDOR_LIMITS_NO_CHANGES)).toBeTruthy();
	});

	it("says it failed and retries; shows nothing without budgets.read", async () => {
		let calls = 0;
		reply = () => (++calls === 1 ? { status: 500, body: { err: "x" } } : { status: 200, body: { data: DATA } });
		const { unmount } = render(<VendorLimitsPanel />);
		fireEvent.click(await screen.findByText(m.ALERTS_RETRY));
		expect((await screen.findAllByText(/Jane Smith · jane/)).length).toBeGreaterThan(0);
		unmount();
		reply = { status: 403, body: { err: "Your role does not allow this: view budgets." } };
		const { container } = render(<VendorLimitsPanel />);
		await waitFor(() => expect(container.textContent).toBe(""));
	});
});
