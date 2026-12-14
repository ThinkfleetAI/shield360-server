/**
 * @jest-environment jsdom
 *
 * SHIELD: Settings → Data collection → Deployment → Edge: installing Edge from
 * this server, with the enroll command and the container alternative.
 */

const TARGETS = [
	{ os: "linux", arch: "amd64", file: "shield360-edge-linux-amd64", label: "Linux (x86-64)", url: "/api/edge/download/shield360-edge-linux-amd64", version: "1.4.0", sha256: "b".repeat(64) },
	{ os: "windows", arch: "arm64", file: "shield360-edge-windows-arm64.exe", label: "Windows (arm64)", url: "/api/edge/download/shield360-edge-windows-arm64.exe", version: "1.4.0" },
];
const mockFire = jest.fn();
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ data: TARGETS, error: null, isLoading: false, fireRequest: mockFire }),
}));
jest.mock("@/store", () => ({ useRootStore: () => "success" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("copy-to-clipboard", () => jest.fn());
// SHIELD: Edge firewall — its card reads its own API; not under test here.
jest.mock("@/components/(playground)/collector/edge-firewall-settings", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/collector/edge-network-firewall-settings", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/collector/edge-honeypots", () => ({ __esModule: true, default: () => null }));

import { fireEvent, render, screen } from "@testing-library/react";
import EdgeSettings from "@/components/(playground)/collector/edge-settings";
import * as m from "@/constants/messages/en";

beforeEach(() => {
	mockFire.mockReset();
	Object.defineProperty(window.navigator, "platform", { value: "Linux x86_64", configurable: true });
});

describe("Edge install card", () => {
	it("loads this server's Edge downloads and shows the install, enroll and docker commands", () => {
		const { container } = render(<EdgeSettings tab="install" />);
		expect(mockFire).toHaveBeenCalledWith(expect.objectContaining({ requestType: "GET", url: "/api/edge/targets" }));
		expect(screen.getByText(m.EDGE_INSTALL_TITLE)).toBeTruthy();
		const text = container.textContent || "";
		expect(text).toContain(`curl -fsSL ${window.location.origin}/api/edge/install-edge.sh | sh`);
		expect(text).toContain("shield360-edge enroll --config edge.yaml");
		expect(text).toContain("123456789012.dkr.ecr.us-east-2.amazonaws.com/shield360-selfhosted:edge-1.4.0");
		expect(text).toContain(m.EDGE_INSTALL_VERSION("1.4.0"));
		const link = screen.getByText("Linux (x86-64)").closest("a") as HTMLAnchorElement;
		expect(link.getAttribute("href")).toBe("/api/edge/download/shield360-edge-linux-amd64");
		expect(text).toContain("b".repeat(64));
		expect(screen.queryByText("Windows (arm64)")).toBeNull();
	});

	it("switches to the PowerShell installer and the Windows downloads", () => {
		const { container } = render(<EdgeSettings tab="install" />);
		fireEvent.click(screen.getByText("Windows"));
		const text = container.textContent || "";
		expect(text).toContain(`iwr -useb ${window.location.origin}/api/edge/install-edge.ps1 | iex`);
		expect(text).toContain("$env:SHIELD360_EDGE_ENROLLMENT_TOKEN");
		expect(screen.getByText("Windows (arm64)")).toBeTruthy();
	});

	it("builds edge.yaml from the Configure step and refuses a bad app name", () => {
		const { container } = render(<EdgeSettings tab="install" />);
		fireEvent.change(screen.getByLabelText(m.EDGE_SETUP_APP), { target: { value: "checkout" } });
		fireEvent.change(screen.getByLabelText(m.EDGE_SETUP_UPSTREAM), { target: { value: "http://app:3000" } });
		expect(container.textContent).toContain('app: "checkout"');
		expect(container.textContent).toContain('upstream: "http://app:3000"');
		expect(container.textContent).toContain("SHIELD360_CONFIG_PUBLIC_KEY='<config-public-key>'");
		fireEvent.change(screen.getByLabelText(m.EDGE_SETUP_APP), { target: { value: "bad name" } });
		expect(screen.getByText(m.EDGE_SETUP_APP_INVALID)).toBeTruthy();
		expect(screen.getByText(m.EDGE_SETUP_FIX_FIELDS)).toBeTruthy();
	});

	it("says when this deployment serves no binary for the system", () => {
		render(<EdgeSettings tab="install" />);
		fireEvent.click(screen.getByText("macOS"));
		expect(screen.getByText(m.EDGE_INSTALL_DOWNLOADS_NONE)).toBeTruthy();
	});
});
