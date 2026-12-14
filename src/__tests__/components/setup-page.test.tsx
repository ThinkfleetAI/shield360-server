/**
 * @jest-environment jsdom
 */
// SHIELD: the one setup page — the live checklist, its links, and tabs that
// stay mounted so an API key shown once survives switching.

const mockReplace = jest.fn();
let mockQuery = "";
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: mockReplace }),
	usePathname: () => "/setup",
	useSearchParams: () => new URLSearchParams(mockQuery),
}));
jest.mock("posthog-js/react", () => ({ usePostHog: () => null }));
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({ project: { currentEnvironment: "production", list: [] } }) }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: () => ({ id: "p1" }), getCurrentProjectEnvironment: () => "production" }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));
jest.mock("@/components/(playground)/feature-page-header", () => ({ __esModule: true, default: ({ title }: { title: string }) => <h1>{title}</h1> }));
jest.mock("@/components/(playground)/connect/connect-app", () => ({ __esModule: true, default: () => <div data-testid="connect-app" /> }));
jest.mock("@/components/(playground)/setup-guides/setup-guides", () => ({ __esModule: true, default: () => <div data-testid="setup-guides" /> }));
jest.mock("@/components/(playground)/setup/setup-logs", () => ({ __esModule: true, default: () => <div data-testid="setup-logs" /> }));
jest.mock("@/components/common/code-block", () => ({ __esModule: true, default: ({ code }: { code: string }) => <pre data-testid="snippet">{code}</pre> }));

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import SetupPage from "@/components/(playground)/setup/setup-page";
import * as m from "@/constants/messages/en";

type Reply = { status: number; body: unknown };
let reply: Reply;
const fetchMock = jest.fn(async () => ({ ok: reply.status < 400, status: reply.status, json: async () => reply.body }) as Response);

const facts = { apps: 2, raspApps: 0, edgeEnrolled: 0, edgeActive: 0, computersEnrolled: 0, computersReporting: 0 };

beforeEach(() => {
	mockQuery = "";
	mockReplace.mockClear();
	fetchMock.mockClear();
	global.fetch = fetchMock as unknown as typeof fetch;
	reply = { status: 200, body: { data: facts } };
});
afterEach(cleanup);

const open = async () => {
	await act(async () => {
		render(<SetupPage />);
	});
};

it("shows what is done and marks what is next, from the live state", async () => {
	await open();
	expect(fetchMock).toHaveBeenCalledWith("/api/connect/setup");
	expect(screen.getByTestId("setup-progress")).toHaveTextContent(m.SETUP_PROGRESS(1, 3));
	expect(screen.getByTestId("setup-step-connect")).toHaveAttribute("data-state", "done");
	expect(screen.getByTestId("setup-step-connect")).toHaveTextContent(m.SETUP_STEP_CONNECT_DONE(2));
	expect(within(screen.getByTestId("setup-step-protect")).getByText(m.SETUP_STEP_NEXT)).toBeInTheDocument();
	expect(within(screen.getByTestId("setup-step-collector")).queryByText(m.SETUP_STEP_NEXT)).toBeNull();
});

// SHIELD: workspace isolation — WAF & RASP is Security's page; Setup is Engineering's.
it("shows protection's state without a link to Security, and links the page to Deployment settings", async () => {
	await open();
	expect(screen.getByTestId("setup-step-protect")).not.toHaveAttribute("href");
	const deployment = screen.getAllByRole("link", { name: m.SETUP_DEPLOYMENT_LINK });
	expect(deployment[0]).toHaveAttribute("href", "/settings/collection");
});

it("says so when everything is done", async () => {
	reply = { status: 200, body: { data: { ...facts, raspApps: 1, computersEnrolled: 1, computersReporting: 1 } } };
	await open();
	expect(screen.getByTestId("setup-progress")).toHaveTextContent(m.SETUP_ALL_DONE);
	expect(screen.queryByText(m.SETUP_STEP_NEXT)).toBeNull();
});

it("marks a step it could not check, and tells nobody to do it", async () => {
	reply = { status: 200, body: { data: { ...facts, apps: null } } };
	await open();
	expect(screen.getByTestId("setup-step-connect")).toHaveAttribute("data-state", "unknown");
	expect(screen.getByTestId("setup-step-connect")).toHaveTextContent(m.SETUP_STEP_UNKNOWN);
});

it("keeps the page usable when the state cannot be read", async () => {
	reply = { status: 403, body: { err: "No database configuration is selected." } };
	await open();
	expect(screen.getByTestId("setup-progress")).toHaveTextContent(m.SETUP_CHECK_FAILED);
	expect(screen.queryByText(m.SETUP_STEP_NEXT)).toBeNull();
	expect(screen.getByTestId("connect-app")).toBeInTheDocument();
});

it("opens the tab in the address and keeps every tab mounted", async () => {
	mockQuery = "tab=collector&ref=signup";
	await open();
	expect(screen.getByRole("tab", { name: m.SETUP_TAB_COLLECTOR })).toHaveAttribute("data-state", "active");
	for (const id of ["connect-app", "setup-guides", "setup-collector", "setup-logs"]) expect(screen.getByTestId(id)).toBeInTheDocument();
});

it("switching tabs keeps the rest of the query string", async () => {
	mockQuery = "ref=signup";
	await open();
	const tab = screen.getByRole("tab", { name: m.SETUP_TAB_GUIDES });
	fireEvent.mouseDown(tab, { button: 0 });
	expect(mockReplace).toHaveBeenCalledWith("/setup?ref=signup&tab=guides", { scroll: false });
});

it("gives the collector command this deployment's own address", async () => {
	await open();
	expect(within(screen.getByTestId("setup-collector")).getAllByTestId("snippet")[0]).toHaveTextContent(`--url ${window.location.origin}`);
});

// SHIELD: install everything — a bare /setup opens every layer on one screen, from the same live state.
it("opens Install everything by default, fed by the same live state", async () => {
	await open();
	expect(screen.getByRole("tab", { name: m.SETUP_TAB_EVERYTHING })).toHaveAttribute("data-state", "active");
	expect(screen.getByTestId("install-layer-sdk")).toHaveAttribute("data-state", "done");
	expect(fetchMock.mock.calls.filter((call: unknown[]) => call[0] === "/api/connect/setup")).toHaveLength(1);
});
