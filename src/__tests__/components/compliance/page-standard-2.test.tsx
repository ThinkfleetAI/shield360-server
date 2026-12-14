/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import Transports from "@/components/(playground)/compliance/transports/transports";
import * as en from "@/constants/messages/en";

// SHIELD: page standard, part 2 — a list page's status tiles filter it to
// what they count, and Total shows everything again.

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams() }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/components/(playground)/demo/demo-read-only", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock("@/components/(playground)/compliance/transports/transport-detail", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/compliance/transports/transport-create", () => ({ __esModule: true, default: () => null }));
const state = { pingStatus: "success", project: { id: "p1" }, environment: "production" };
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector(state) }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: (s: typeof state) => s.pingStatus }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: (s: typeof state) => s.project, getCurrentProjectEnvironment: (s: typeof state) => s.environment }));
const fireRequest = jest.fn();
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({
		fireRequest,
		reset: jest.fn(),
		data: { transports: [], counts: { submitted: 2, approved: 1, released: 5, rolled_back: 0 }, environments: [], names: {}, canManage: true, canRequest: true },
		error: null,
		isFetched: true,
		isLoading: false,
	}),
}));

// Effects re-request after each click; under a saturated test run the default one-second wait can be too short.
const slow = { timeout: 5000 };

describe("transports' status tiles", () => {
	it("filter the list by the status each counts, and Total shows them all", async () => {
		render(<Transports />);
		const lastUrl = () => fireRequest.mock.calls.at(-1)[0].url as string;
		await waitFor(() => expect(fireRequest).toHaveBeenCalled(), slow);
		expect(lastUrl()).toBe("/api/governance/transports");
		fireEvent.click(screen.getByRole("button", { name: `Open ${en.TRANSPORT_UI_TILE_AWAITING}` }));
		await waitFor(() => expect(lastUrl()).toBe("/api/governance/transports?status=submitted"), slow);
		expect(screen.getByRole("button", { name: `Open ${en.TRANSPORT_UI_TILE_AWAITING}` })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: `Open ${en.TRANSPORT_UI_TILE_TOTAL}` }));
		await waitFor(() => expect(lastUrl()).toBe("/api/governance/transports"), slow);
	}, 20_000);
});
