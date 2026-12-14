/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import EdgeBlockButton, { EDGE_FIREWALL_HREF } from "@/components/(playground)/detections/edge-block-button";
import getMessage from "@/constants/messages";

// SHIELD: Block this IP on an Edge event: blocks, says so, offers undo.

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock("sonner", () => ({ toast: { success: (...a: unknown[]) => mockToast.success(...a), error: (...a: unknown[]) => mockToast.error(...a) } }));
const mockFire = jest.fn();
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => ({ fireRequest: mockFire, isLoading: false }) }));

const m = getMessage();

beforeEach(() => {
	mockFire.mockReset();
	mockToast.success.mockReset();
	mockToast.error.mockReset();
});

it("blocks the address, then undoes it", () => {
	mockFire.mockImplementation(({ requestType, successCb }) => successCb(requestType === "POST" ? { address: "203.0.113.7", changed: true } : { address: "203.0.113.7", changed: true }));
	render(<EdgeBlockButton address="203.0.113.7" />);
	expect(screen.getByRole("link", { name: m.EDGE_BLOCK_MANAGE })).toHaveAttribute("href", EDGE_FIREWALL_HREF);

	fireEvent.click(screen.getByRole("button", { name: m.EDGE_BLOCK_IP }));
	expect(mockFire).toHaveBeenLastCalledWith(expect.objectContaining({ requestType: "POST", url: "/api/edge/blocked-addresses", body: JSON.stringify({ address: "203.0.113.7" }) }));
	expect(mockToast.success).toHaveBeenLastCalledWith(m.EDGE_BLOCK_DONE("203.0.113.7"));
	expect(screen.getByText(m.EDGE_BLOCK_APPLIES)).toBeInTheDocument();

	fireEvent.click(screen.getByRole("button", { name: m.EDGE_UNBLOCK }));
	expect(mockFire).toHaveBeenLastCalledWith(expect.objectContaining({ requestType: "DELETE", url: "/api/edge/blocked-addresses?address=203.0.113.7" }));
	expect(mockToast.success).toHaveBeenLastCalledWith(m.EDGE_UNBLOCK_DONE("203.0.113.7"));
	expect(screen.getByRole("button", { name: m.EDGE_BLOCK_IP })).toBeInTheDocument();
});

it("names a network as a network and shows the server's refusal", () => {
	mockFire.mockImplementation(({ failureCb }) => failureCb(m.EDGE_BLOCK_REFUSED.private));
	render(<EdgeBlockButton address="203.0.113.0/24" />);
	fireEvent.click(screen.getByRole("button", { name: m.EDGE_BLOCK_NETWORK }));
	expect(mockToast.error).toHaveBeenCalledWith(m.EDGE_BLOCK_REFUSED.private);
	expect(screen.getByRole("button", { name: m.EDGE_BLOCK_NETWORK })).toBeInTheDocument();
});
