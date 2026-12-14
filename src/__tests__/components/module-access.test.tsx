/** @jest-environment jsdom */
import { render, screen } from "@testing-library/react";
import {
	EnterpriseFeatureAccessProvider,
	EnterpriseFeatureRouteGate,
} from "@/components/enterprise-feature-access-provider";
import { useIsNavLinkLocked, useNavLinkLockedModule } from "@/features/nav-locks";
import { moduleAccessOf } from "@/lib/modules/access";
import { withoutHiddenModules } from "@/lib/modules/sidebar";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";
import type { SidebarItemProps } from "@/types/sidebar";

// SHIELD: product modules — the UI side: locked sidebar links with an upsell,
// the upgrade panel in place of a page, Home teasers, the demo holding
// everything, and an Auditor seeing Compliance only.

const mockPath = { value: "/costs" };
jest.mock("next/navigation", () => ({ usePathname: () => mockPath.value }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

const snapshot = (modules?: Partial<ModuleAccessSnapshot>) => ({
	accounts: [],
	selectedAccountId: "",
	accessByAccountId: {},
	...(modules ? { modules: { enforced: true, granted: ["developer"], channel: "hosted", auditor: false, grants: [], ...modules } as ModuleAccessSnapshot } : {}),
});

function NavProbe({ link }: { link: string }) {
	const locked = useIsNavLinkLocked(link);
	const lockedModule = useNavLinkLockedModule(link);
	return <p data-testid={link}>{locked ? `locked:${lockedModule ?? "plan"}` : "open"}</p>;
}

describe("module access in the UI", () => {
	it("locks nothing where modules are not sold (CE, or no snapshot)", () => {
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot()}>
				<NavProbe link="/costs" />
				<EnterpriseFeatureRouteGate>
					<p>page</p>
				</EnterpriseFeatureRouteGate>
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByTestId("/costs").textContent).toBe("open");
		expect(screen.getByText("page")).toBeTruthy();
	});

	it("shows the upgrade panel in place of a locked page, pointing to Billing (hosted)", () => {
		mockPath.value = "/costs";
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot({})}>
				<EnterpriseFeatureRouteGate>
					<p>page</p>
				</EnterpriseFeatureRouteGate>
			</EnterpriseFeatureAccessProvider>
		);
		const panel = screen.getByTestId("module-upgrade-panel");
		expect(panel.getAttribute("data-module")).toBe("finance");
		expect(screen.queryByText("page")).toBeNull();
		expect(screen.getByText("See plans in Billing").closest("a")?.getAttribute("href")).toBe("/settings/billing");
	});

	it("points a self-hosted deployment to Settings → License", () => {
		mockPath.value = "/compliance/controls";
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot({ channel: "self-hosted" })}>
				<EnterpriseFeatureRouteGate>
					<p>page</p>
				</EnterpriseFeatureRouteGate>
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByText("Add a module license").closest("a")?.getAttribute("href")).toBe("/settings/license");
	});

	it("leaves core and held pages alone", () => {
		mockPath.value = "/settings/profile";
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot({})}>
				<EnterpriseFeatureRouteGate>
					<p>page</p>
				</EnterpriseFeatureRouteGate>
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByText("page")).toBeTruthy();
	});
});

describe("sidebar locks", () => {
	it("marks links of missing modules with the module, and leaves the rest open", () => {
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot({})}>
				<NavProbe link="/costs?tab=budgets" />
				<NavProbe link="/compliance/controls" />
				<NavProbe link="/visibility/people" />
				<NavProbe link="/prompt-hub" />
				<NavProbe link="/compliance/audit-log" />
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByTestId("/costs?tab=budgets").textContent).toBe("locked:finance");
		expect(screen.getByTestId("/compliance/controls").textContent).toBe("locked:compliance");
		expect(screen.getByTestId("/visibility/people").textContent).toBe("locked:security");
		expect(screen.getByTestId("/prompt-hub").textContent).toBe("open");
		expect(screen.getByTestId("/compliance/audit-log").textContent).toBe("open");
	});

	// SHIELD: workspace isolation — Engineering's Logs and Traces open with
	// Observability, Security's own copies with Security, on both channels.
	it.each([
		["hosted", ["security"], "/security/logs", "/security/traces"],
		["hosted", ["observability"], "/logs", "/logs/traces"],
		["self-hosted", ["security"], "/security/logs", "/security/traces"],
		["self-hosted", ["observability"], "/logs", "/logs/traces"],
	] as const)("leaves Logs and Traces open on %s for an organization holding %j", (channel, granted, logs, traces) => {
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot({ channel, granted: [...granted] })}>
				<NavProbe link={logs} />
				<NavProbe link={traces} />
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByTestId(logs).textContent).toBe("open");
		expect(screen.getByTestId(traces).textContent).toBe("open");
	});

	it("locks Engineering's Logs for an organization holding Security alone", () => {
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot({ granted: ["security"] })}>
				<NavProbe link="/logs" />
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByTestId("/logs").textContent).toBe("locked:observability");
	});

	it("locks Logs for an organization holding neither module", () => {
		render(
			<EnterpriseFeatureAccessProvider snapshot={snapshot({ granted: ["compliance"] })}>
				<NavProbe link="/logs" />
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByTestId("/logs").textContent).toBe("locked:observability");
	});

	it("hides other modules from an Auditor, keeping Compliance and the platform", () => {
		const access = moduleAccessOf({ enforced: true, granted: ["compliance"], channel: "hosted", auditor: true, grants: [] });
		const links = (items: SidebarItemProps[]) =>
			items
				.flatMap((item) => (item.type === "section" ? [...(item.children || []), ...(item.groups || []).flatMap((g) => g.children)] : [item]))
				// A hub's tabs count as shown.
				.flatMap((item) => [item, ...((item as { children?: SidebarItemProps[] }).children || [])])
				.map((i) => (i as { link?: string }).link);
		const shown = links(withoutHiddenModules(SIDEBAR_ITEMS_V2, (link) => access.lockedModuleFor(link) !== null));
		expect(shown).toContain("/compliance/controls");
		expect(shown).toContain("/compliance/audit-log");
		expect(shown).toContain("/settings/profile");
		expect(shown).not.toContain("/costs");
		expect(shown).not.toContain("/visibility");
		expect(shown).not.toContain("/prompt-hub");
	});

	it("gives the demo (every module) no locks", () => {
		const access = moduleAccessOf({ enforced: true, granted: ["developer", "observability", "finance", "compliance", "security"], channel: "hosted", auditor: false, grants: [] });
		for (const link of ["/costs", "/compliance/controls", "/visibility", "/prompt-hub"]) expect(access.lockedModuleFor(link)).toBeNull();
	});
});
