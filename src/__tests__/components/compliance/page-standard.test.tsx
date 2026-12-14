/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Tile, ValueTile } from "@/components/(playground)/compliance/parts";
import { StatTile } from "@/components/(playground)/collector/parts";
import AuditLog from "@/components/(playground)/compliance/audit-log";
import { Laptop } from "lucide-react";

// SHIELD: page standard — every number leads somewhere: a tile with a link
// opens the list behind it, one with a click filters its page; the audit
// log's tiles filter its records by category.

jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));
jest.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { error: jest.fn() } }));
const state = { filter: { timeLimit: { start: "2026-10-01T00:00:00Z", end: "2026-10-30T00:00:00Z" }, timeLimitType: "CUSTOM" }, pingStatus: "success" };
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector(state) }));
jest.mock("@/selectors/filter", () => ({ getFilterDetails: (s: typeof state) => s.filter }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: (s: typeof state) => s.pingStatus }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: (f: unknown) => ({ timeLimit: (f as typeof state.filter).timeLimit }) }));
const fireRequest = jest.fn();
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({
		fireRequest,
		data: { summary: { events: 9, changes: 4, access: 3, signIns: 2, failedSignIns: 1, denied: 0 }, events: [], topActors: [], truncated: false },
		error: null,
		isFetched: true,
		isLoading: false,
	}),
}));

describe("tiles", () => {
	it("stay plain without a link or a click", () => {
		render(<Tile label="People" value={3} />);
		expect(screen.queryByRole("link")).toBeNull();
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("open the list behind the number", () => {
		render(
			<>
				<Tile href="/visibility/people" label="People" value={3} />
				<ValueTile href="/compliance/data-protection" label="Blocked" value="12" />
				<StatTile href="/visibility/computers" heading="Computers" value="5" icon={Laptop} />
			</>
		);
		expect(screen.getByRole("link", { name: "Open People" })).toHaveAttribute("href", "/visibility/people");
		expect(screen.getByRole("link", { name: "Open Blocked" })).toHaveAttribute("href", "/compliance/data-protection");
		expect(screen.getByRole("link", { name: "Open Computers" })).toHaveAttribute("href", "/visibility/computers");
	});

	it("filter their page, and show which filter is on", () => {
		const onClick = jest.fn();
		render(<Tile onClick={onClick} pressed label="Not approved" value={2} />);
		const tile = screen.getByRole("button", { name: "Open Not approved" });
		expect(tile).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(tile);
		expect(onClick).toHaveBeenCalled();
	});
});

describe("the audit log's tiles", () => {
	beforeEach(() => fireRequest.mockClear());

	it("filter the records by category, and Records shows them all again", async () => {
		render(<AuditLog />);
		const lastCategory = () => JSON.parse(fireRequest.mock.calls.at(-1)[0].body).category;
		await waitFor(() => expect(fireRequest).toHaveBeenCalled());
		expect(lastCategory()).toBeUndefined();
		fireEvent.click(screen.getByRole("button", { name: "Open Data access" }));
		await waitFor(() => expect(lastCategory()).toBe("access"));
		expect(screen.getByRole("button", { name: "Open Data access" })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: "Open Records" }));
		await waitFor(() => expect(lastCategory()).toBeUndefined());
		// SHIELD: drill-down — Denied opens every denied record, Failed sign-ins the failed sign-in records.
		const lastOutcome = () => JSON.parse(fireRequest.mock.calls.at(-1)[0].body).outcome;
		fireEvent.click(screen.getByRole("button", { name: "Open Denied" }));
		await waitFor(() => expect(lastOutcome()).toBe("denied"));
		expect(lastCategory()).toBeUndefined();
		fireEvent.click(screen.getByRole("button", { name: "Open Failed sign-ins" }));
		await waitFor(() => expect(lastOutcome()).toBe("failed"));
		expect(lastCategory()).toBe("auth");
	});
});
