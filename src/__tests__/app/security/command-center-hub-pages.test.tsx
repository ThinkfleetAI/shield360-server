/**
 * @jest-environment jsdom
 *
 * SHIELD: one Security command center — the hub's pages keep their own
 * addresses and their own gates: Overview behind the runtime protection view,
 * AI Defense deciding on its route (the full view, or agents only), and AI
 * containment (was Security → Rules → AI Defense) behind collector.read with a
 * project, as that tab was.
 */
import { render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("@/components/rbac/feature-access", () => ({
	__esModule: true,
	default: ({ access, requireProject, children }: { access: string; requireProject?: boolean; children: React.ReactNode }) => (
		<div data-testid={`gate-${access}${requireProject ? "-project" : ""}`}>{children}</div>
	),
}));
jest.mock("@/components/(playground)/feature-page-header", () => ({
	__esModule: true,
	default: ({ eyebrow, title }: { eyebrow?: string; title: string }) => (
		<header>
			<span>{eyebrow}</span>
			<h1>{title}</h1>
		</header>
	),
}));
jest.mock("@/components/(playground)/security/command-center/security-command-center", () => ({ __esModule: true, default: () => <div data-testid="scc" /> }));
jest.mock("@/components/(playground)/security/ai-defense/ai-defense-command-center", () => ({ __esModule: true, default: () => <div data-testid="aid" /> }));
jest.mock("@/components/(playground)/ai-defense-rogue/ai-defense-panel", () => ({ __esModule: true, default: () => <div data-testid="containment" /> }));
// SHIELD: landing — Home's "Security at a glance" tops the Overview; it waits for the project's database.
jest.mock("@/components/(playground)/home/posture/home-posture", () => ({ __esModule: true, default: () => <section data-testid="glance" /> }));
let mockConfigs: unknown[] | undefined = [{ id: "cfg-1" }];
jest.mock("@/store", () => ({ useRootStore: () => mockConfigs }));

import SecurityCommandCenterPage from "@/app/(playground)/security/page";
import AiDefensePage from "@/app/(playground)/security/ai-defense/page";
import AiContainmentPage from "@/app/(playground)/security/ai-defense/containment/page";

const m = getMessage();

describe("the Security command center's pages", () => {
	it("keeps the Overview behind the runtime protection view", () => {
		render(<SecurityCommandCenterPage />);
		expect(screen.getByTestId("gate-compliance.dataprotection.view-project")).toContainElement(screen.getByTestId("scc"));
	});

	// SHIELD: landing — the command center is the main page; Home's security section is its first part.
	it("shows Security at a glance at the top of the Overview, inside the same gate", () => {
		mockConfigs = [{ id: "cfg-1" }];
		render(<SecurityCommandCenterPage />);
		const gate = screen.getByTestId("gate-compliance.dataprotection.view-project");
		const glance = screen.getByTestId("glance");
		expect(gate).toContainElement(glance);
		expect(glance.compareDocumentPosition(screen.getByTestId("scc")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("leaves the glance out until the project has a database, and the command center says what is missing", () => {
		for (const configs of [undefined, []]) {
			mockConfigs = configs;
			const { unmount } = render(<SecurityCommandCenterPage />);
			expect(screen.queryByTestId("glance")).not.toBeInTheDocument();
			expect(screen.getByTestId("scc")).toBeInTheDocument();
			unmount();
		}
		mockConfigs = [{ id: "cfg-1" }];
	});

	it("leaves AI Defense to its route, which decides the full or agents-only view", () => {
		render(<AiDefensePage />);
		expect(screen.getByTestId("aid")).toBeInTheDocument();
		expect(screen.queryByTestId(/^gate-/)).not.toBeInTheDocument();
	});

	it("keeps AI containment behind collector.read and a project, as the Rules tab was", () => {
		render(<AiContainmentPage />);
		expect(screen.getByTestId("gate-collector.read-project")).toContainElement(screen.getByTestId("containment"));
		expect(screen.getByRole("heading", { name: m.AIDR_NAV })).toBeInTheDocument();
		expect(screen.getByText(m.SCC_TITLE)).toBeInTheDocument();
	});
});
