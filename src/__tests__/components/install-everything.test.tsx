/**
 * @jest-environment jsdom
 */
// SHIELD: install everything — every layer with its live state (loading,
// error, not installed, no permission, installed), its install steps and its
// page, linked only when the person holds that page's workspace.

let mockHeld: ((module: string) => boolean) | null = null;
jest.mock("@/features/module-access", () => ({
	useModuleAccess: () => ({ holds: (module: string) => (mockHeld ? mockHeld(module) : true), roleView: null, auditor: false, workspaces: undefined }),
}));
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({}) }));
jest.mock("@/selectors/project", () => ({ getCurrentProjectEnvironment: () => "staging" }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));
jest.mock("@/components/common/code-block", () => ({ __esModule: true, default: ({ code }: { code: string }) => <pre data-testid="snippet">{code}</pre> }));

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import InstallEverything from "@/components/(playground)/setup/install-everything";
import * as m from "@/constants/messages/en";
import { UNREAD_SETUP_FACTS, type SetupFacts } from "@/lib/platform/connect/setup-state";

const empty: SetupFacts = {
	apps: 0,
	raspApps: 0,
	edgeEnrolled: 0,
	edgeActive: 0,
	computersEnrolled: 0,
	computersReporting: 0,
	controllerHosts: 0,
	controllerReporting: 0,
	controllerAvailable: true,
	hostAgents: 0,
	hostAgentsReporting: 0,
	browserKeys: 0,
	browserKeysUsed: 0,
	codingAgentSessions: 0,
	patchFeed: null,
	patchFeedRead: true,
	autoPatch: "monitor",
};
const some: SetupFacts = {
	...empty,
	apps: 4,
	raspApps: 2,
	edgeEnrolled: 3,
	edgeActive: 3,
	hostAgents: 2,
	hostAgentsReporting: 0,
	patchFeed: { version: "2026.11.30", publishedAt: new Date().toISOString() },
};

afterEach(() => {
	cleanup();
	mockHeld = null;
});

const show = async (facts: SetupFacts | null, failed = false) => {
	await act(async () => {
		render(<InstallEverything facts={facts} failed={failed} />);
	});
};
const row = (id: string) => screen.getByTestId(`install-layer-${id}`);

it("shows every layer in order while the state loads, with its steps still available", async () => {
	await show(null);
	expect(screen.getByTestId("install-summary")).toHaveTextContent(m.INSTALL_CHECKING);
	const ids = screen.getAllByRole("listitem").map((li) => li.getAttribute("data-testid"));
	expect(ids.slice(0, 8)).toEqual(["sdk", "operator", "edge", "hostAgent", "controller", "browser", "patchFeed", "codingAgents"].map((id) => `install-layer-${id}`));
	for (const li of screen.getAllByRole("listitem")) expect(li).toHaveAttribute("data-state", "loading");
	fireEvent.click(within(row("controller")).getByRole("button", { name: m.INSTALL_SHOW_STEPS }));
	expect(within(row("controller")).getAllByTestId("snippet")[0]).toHaveTextContent("--set controller.enabled=true");
});

it("says the state could not be read and keeps the install steps", async () => {
	await show(null, true);
	expect(screen.getByTestId("install-summary")).toHaveTextContent(m.INSTALL_CHECK_FAILED);
	expect(within(row("sdk")).getByRole("button", { name: m.INSTALL_SHOW_STEPS })).toBeInTheDocument();
});

it("in an empty environment, says nothing is installed and opens the first row's steps", async () => {
	await show(empty);
	expect(screen.getByTestId("install-summary")).toHaveTextContent(m.INSTALL_NOTHING_YET);
	expect(row("sdk")).toHaveAttribute("data-state", "todo");
	expect(screen.getByTestId("install-state-sdk")).toHaveTextContent(m.INSTALL_STATE_LABELS.todo);
	expect(screen.getByTestId("install-steps-sdk")).toBeInTheDocument();
	expect(screen.queryByTestId("install-steps-edge")).toBeNull();
	// The commands carry this deployment's address and the current environment, never a key.
	expect(within(row("sdk")).getAllByTestId("snippet")[1]).toHaveTextContent(`SHIELD360_URL=${window.location.origin}`);
	expect(within(row("sdk")).getAllByTestId("snippet")[1]).toHaveTextContent("<your API key>");
});

it("shows each layer's live state and counts", async () => {
	await show(some);
	expect(row("sdk")).toHaveAttribute("data-state", "done");
	expect(screen.getByTestId("install-detail-sdk")).toHaveTextContent(m.INSTALL_DETAIL_SDK(4, 2));
	expect(row("edge")).toHaveAttribute("data-state", "done");
	expect(row("hostAgent")).toHaveAttribute("data-state", "waiting");
	expect(screen.getByTestId("install-detail-hostAgent")).toHaveTextContent(m.INSTALL_DETAIL_REPORTING(2, 0, "host", "hosts"));
	expect(row("controller")).toHaveAttribute("data-state", "todo");
	expect(row("operator")).toHaveAttribute("data-state", "unchecked");
	expect(screen.getByTestId("install-detail-operator")).toHaveTextContent(m.INSTALL_DETAIL_OPERATOR);
	expect(row("patchFeed")).toHaveAttribute("data-state", "done");
	expect(screen.getByTestId("install-summary")).toHaveTextContent(m.INSTALL_PROGRESS(3, 8));
	// The first row that needs doing is open: the host agent, installed but silent.
	expect(screen.getByTestId("install-steps-hostAgent")).toBeInTheDocument();
});

it("says a layer could not be checked when the role does not reach it", async () => {
	await show({ ...some, hostAgents: null, hostAgentsReporting: null, controllerHosts: null, controllerReporting: null });
	expect(row("hostAgent")).toHaveAttribute("data-state", "unknown");
	expect(screen.getByTestId("install-detail-hostAgent")).toHaveTextContent(m.SETUP_STEP_UNKNOWN);
	expect(screen.getByTestId("install-state-controller")).toHaveTextContent(m.INSTALL_STATE_LABELS.unknown);
});

it("shows the controller as not in this edition", async () => {
	await show({ ...some, controllerAvailable: false });
	expect(row("controller")).toHaveAttribute("data-state", "unavailable");
	expect(screen.getByTestId("install-detail-controller")).toHaveTextContent(m.INSTALL_DETAIL_UNAVAILABLE);
});

it("drills each row down to its page and links where its key is made", async () => {
	await show(some);
	expect(within(row("controller")).getByRole("link", { name: m.INSTALL_OPEN })).toHaveAttribute("href", "/security/vulnerabilities?tab=os");
	expect(within(row("hostAgent")).getByRole("link", { name: m.INSTALL_OPEN })).toHaveAttribute("href", "/security/hosts");
	expect(within(row("hostAgent")).getByRole("link", { name: m.INSTALL_KEY_ACTIONS.installKey })).toHaveAttribute("href", "/settings/collection?tab=collectors");
	expect(within(row("controller")).getByRole("link", { name: m.INSTALL_KEY_ACTIONS.apiKey })).toHaveAttribute("href", "/settings/api-keys");
	expect(within(row("edge")).getByRole("link", { name: m.INSTALL_KEY_ACTIONS.edgeToken })).toHaveAttribute("href", "/security/waf/edge");
});

it("does not link a page in a workspace the person does not hold", async () => {
	mockHeld = () => false;
	await show(some);
	expect(within(row("controller")).queryByRole("link", { name: m.INSTALL_OPEN })).toBeNull();
	expect(within(row("controller")).getByText(m.INSTALL_NO_LINK)).toBeInTheDocument();
	// Settings belong to no workspace, so key pages stay linked.
	expect(within(row("controller")).getByRole("link", { name: m.INSTALL_KEY_ACTIONS.apiKey })).toBeInTheDocument();
});

it("says so when every checkable layer reports", async () => {
	await show({
		...some,
		controllerHosts: 1,
		controllerReporting: 1,
		hostAgentsReporting: 2,
		browserKeys: 1,
		browserKeysUsed: 1,
		codingAgentSessions: 2,
		computersEnrolled: 1,
		computersReporting: 1,
	});
	expect(screen.getByTestId("install-summary")).toHaveTextContent(m.INSTALL_ALL_DONE);
});

it("never shows not installed for facts it has not read", async () => {
	await show(UNREAD_SETUP_FACTS);
	for (const li of screen.getAllByRole("listitem")) expect(li.getAttribute("data-state")).not.toBe("todo");
});
