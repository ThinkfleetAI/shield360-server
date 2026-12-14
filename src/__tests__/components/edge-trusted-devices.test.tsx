/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from "@testing-library/react";
import EdgeTrustedDevices, { deviceRequestsHref } from "@/components/(playground)/collector/edge-trusted-devices";
import getMessage from "@/constants/messages";

// SHIELD: trusted device keys — Security → WAF → Edge instances → Trusted
// devices: loading, empty, error with retry, read-only, the list with its
// drill-downs, and revoking one device or a user's devices behind a confirm.

const m = getMessage();
const mockFire = jest.fn();
let mockState: { data: unknown; error: unknown; isLoading: boolean } = { data: null, error: null, isLoading: false };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ ...mockState, fireRequest: mockFire }),
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const device = (over: Record<string, unknown> = {}) => ({
	kid: "cldevice0000000001",
	userRef: "user_8f2a91",
	label: "Ada's laptop",
	trust: "software",
	scope: { app: "", routes: [], paths: [] },
	createdAt: "2026-11-01T00:00:00.000Z",
	lastSeenAt: null,
	expiresAt: "2027-11-01T00:00:00.000Z",
	revokedAt: null,
	status: "active",
	...over,
});
const loaded = (devices: unknown[], canManage = true) => ({ data: { devices, truncated: false, canManage }, error: null, isLoading: false });

beforeEach(() => {
	mockFire.mockReset();
	mockState = loaded([device(), device({ kid: "cldevice0000000002", userRef: "kiosk_1", label: "", trust: "hardware", scope: { app: "", routes: [], paths: ["/display"] } })]);
});

it("loads the current environment's devices on mount", () => {
	render(<EdgeTrustedDevices reloadKey="1" disabled={false} />);
	expect(mockFire).toHaveBeenCalledWith(expect.objectContaining({ requestType: "GET", url: "/api/edge/trusted-devices" }));
});

it("shows loading, an error with retry, and the empty state", () => {
	mockState = { data: null, error: null, isLoading: true };
	const { rerender } = render(<EdgeTrustedDevices reloadKey="1" disabled={false} />);
	expect(screen.getByRole("status", { name: m.TRUSTED_DEVICES_LOADING })).toBeTruthy();
	mockState = { data: null, error: "boom", isLoading: false };
	rerender(<EdgeTrustedDevices reloadKey="1" disabled={false} />);
	expect(screen.getByText(m.TRUSTED_DEVICES_LOAD_FAILED)).toBeTruthy();
	mockFire.mockClear();
	fireEvent.click(screen.getByRole("button", { name: m.TRUSTED_DEVICES_RETRY }));
	expect(mockFire).toHaveBeenCalledWith(expect.objectContaining({ requestType: "GET" }));
	mockState = loaded([]);
	rerender(<EdgeTrustedDevices reloadKey="1" disabled={false} />);
	expect(screen.getByText(m.TRUSTED_DEVICES_EMPTY)).toBeTruthy();
});

it("loads nothing for an environment without a database", () => {
	render(<EdgeTrustedDevices reloadKey="1" disabled />);
	expect(screen.getByText(m.EDGE_DISABLED_NOTICE)).toBeTruthy();
	expect(mockFire).not.toHaveBeenCalled();
});

it("lists devices with trust, scope and a drill-down to the requests each signed", () => {
	render(<EdgeTrustedDevices reloadKey="1" disabled={false} />);
	const rows = screen.getAllByTestId("trusted-device-row");
	expect(rows).toHaveLength(2);
	expect(within(rows[0]).getByText("user_8f2a91")).toBeTruthy();
	expect(within(rows[1]).getByText(m.TRUSTED_DEVICES_TRUST.hardware)).toBeTruthy();
	expect(within(rows[1]).getByText(m.TRUSTED_DEVICES_SCOPE("", [], ["/display"]))).toBeTruthy();
	expect(within(rows[0]).getByRole("link", { name: m.TRUSTED_DEVICES_REQUESTS }).getAttribute("href")).toBe(deviceRequestsHref("cldevice0000000001"));
	expect(deviceRequestsHref("cldevice0000000001")).toBe("/security/traces?cf=SpanAttributes%7Cshield360.edge.device.id%7Ccldevice0000000001");
});

it("filters to one user from a row", () => {
	render(<EdgeTrustedDevices reloadKey="1" disabled={false} />);
	mockFire.mockClear();
	fireEvent.click(screen.getByRole("button", { name: "user_8f2a91" }));
	expect(mockFire).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/edge/trusted-devices?userRef=user_8f2a91" }));
	expect(screen.getByText(m.TRUSTED_DEVICES_SHOWING_USER("user_8f2a91"))).toBeTruthy();
});

it("revokes one device only after the confirm", () => {
	render(<EdgeTrustedDevices reloadKey="1" disabled={false} />);
	mockFire.mockClear();
	const row = screen.getAllByTestId("trusted-device-row")[0];
	fireEvent.click(within(row).getByRole("button", { name: m.TRUSTED_DEVICES_REVOKE }));
	expect(mockFire).not.toHaveBeenCalled();
	expect(screen.getByText(m.TRUSTED_DEVICES_REVOKE_CONFIRM("Ada's laptop", "user_8f2a91"))).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: m.TRUSTED_DEVICES_CONFIRM }));
	expect(mockFire).toHaveBeenCalledWith(expect.objectContaining({ requestType: "DELETE", url: "/api/edge/trusted-devices/cldevice0000000001" }));
});

it("revokes all of a user's devices after the confirm, and cancel does nothing", () => {
	render(<EdgeTrustedDevices reloadKey="1" disabled={false} />);
	mockFire.mockClear();
	const row = screen.getAllByTestId("trusted-device-row")[1];
	fireEvent.click(within(row).getByRole("button", { name: m.TRUSTED_DEVICES_REVOKE_USER }));
	fireEvent.click(screen.getByRole("button", { name: m.TRUSTED_DEVICES_CANCEL }));
	expect(mockFire).not.toHaveBeenCalled();
	fireEvent.click(within(row).getByRole("button", { name: m.TRUSTED_DEVICES_REVOKE_USER }));
	expect(screen.getByText(m.TRUSTED_DEVICES_REVOKE_USER_CONFIRM("kiosk_1"))).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: m.TRUSTED_DEVICES_CONFIRM }));
	expect(mockFire).toHaveBeenCalledWith(expect.objectContaining({ requestType: "DELETE", url: "/api/edge/trusted-devices?userRef=kiosk_1" }));
});

it("is read-only without permission to manage: no revoke buttons, and says why", () => {
	mockState = loaded([device()], false);
	render(<EdgeTrustedDevices reloadKey="1" disabled={false} />);
	expect(screen.getByText(m.TRUSTED_DEVICES_READ_ONLY)).toBeTruthy();
	expect(screen.queryByRole("button", { name: m.TRUSTED_DEVICES_REVOKE })).toBeNull();
	expect(screen.getByRole("link", { name: m.TRUSTED_DEVICES_REQUESTS })).toBeTruthy();
});
