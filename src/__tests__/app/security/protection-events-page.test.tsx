/**
 * @jest-environment jsdom
 *
 * SHIELD: security consolidation — App protection → Events: the Edge WAF,
 * RASP and host layers on one page, each the view its old page rendered and
 * behind that page's gate; the free app-protection tool sees WAF and RASP only.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

const replace = jest.fn();
let search = "";
let hostsLocked = false;
jest.mock("next/navigation", () => ({ useRouter: () => ({ replace }), usePathname: () => "/security/events", useSearchParams: () => new URLSearchParams(search) }));
jest.mock("@/components/rbac/feature-access", () => ({
	__esModule: true,
	default: ({ access, children }: { access: string; children: React.ReactNode }) => <div data-testid={`gate-${access}`}>{children}</div>,
}));
jest.mock("@/features/module-access", () => ({ useModuleAccess: () => ({ lockedModuleForApi: (path: string) => (hostsLocked && path.startsWith("/api/host-agent") ? "security" : null) }) }));
jest.mock("@/components/(playground)/detections/runtime-events", () => ({ __esModule: true, default: ({ only }: { only?: string }) => <div data-testid="runtime-events">{only}</div> }));
jest.mock("@/components/(playground)/security/rasp/rasp-attacks", () => ({ __esModule: true, default: () => <div data-testid="rasp-attacks" /> }));
jest.mock("@/components/(playground)/security/hosts/host-agent-view", () => ({ __esModule: true, default: () => <div data-testid="host-agent" /> }));

import ProtectionEventsPage from "@/app/(playground)/security/events/page";

const m = getMessage();

beforeEach(() => {
	replace.mockClear();
	search = "";
	hostsLocked = false;
});

describe("the Events page", () => {
	it("opens on the Edge WAF, behind its old gate, with each layer a filter", () => {
		render(<ProtectionEventsPage />);
		expect(screen.getByText(m.PEV_PAGE_DESCRIPTION)).toBeInTheDocument();
		expect(screen.getByTestId("gate-compliance.dataprotection.view")).toContainElement(screen.getByTestId("runtime-events"));
		fireEvent.click(screen.getByRole("button", { name: m.PEV_LAYER_LABELS.rasp }));
		expect(replace).toHaveBeenLastCalledWith("/security/events?layer=rasp", { scroll: false });
		fireEvent.click(screen.getByRole("button", { name: m.PEV_LAYER_LABELS.host }));
		expect(replace).toHaveBeenLastCalledWith("/security/events?layer=host", { scroll: false });
	});

	it("shows RASP attacks and the host agent behind their old pages' gates", () => {
		search = "layer=rasp&app=shop";
		const { unmount } = render(<ProtectionEventsPage />);
		expect(screen.getByTestId("gate-compliance.dataprotection.view")).toContainElement(screen.getByTestId("rasp-attacks"));
		expect(screen.getByRole("button", { name: m.PEV_LAYER_LABELS.rasp })).toHaveAttribute("aria-pressed", "true");
		unmount();
		search = "layer=host";
		render(<ProtectionEventsPage />);
		expect(screen.getByTestId("gate-collector.read")).toContainElement(screen.getByTestId("host-agent"));
	});

	it("offers no host layer to the free app-protection tool, and falls back to the WAF", () => {
		hostsLocked = true;
		search = "layer=host";
		render(<ProtectionEventsPage />);
		expect(screen.queryByRole("button", { name: m.PEV_LAYER_LABELS.host })).toBeNull();
		expect(screen.queryByTestId("host-agent")).toBeNull();
		expect(screen.getByTestId("runtime-events")).toBeInTheDocument();
	});
});
