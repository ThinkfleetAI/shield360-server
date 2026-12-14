/**
 * @jest-environment jsdom
 *
 * SHIELD: our networks — the editor in Rules → Protection settings: lists the
 * organization's networks, "Add my current IP" posts the address the server
 * saw, a bad network is caught before it is sent, and a role that may not
 * change the list sees it read-only.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

import OurNetworks from "@/components/(playground)/security/rules/our-networks";

const m = getMessage();
let manage = true;
let calls: { url: string; init?: RequestInit }[] = [];
beforeEach(() => {
	manage = true;
	calls = [];
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), init });
		if (init?.method === "POST") return { ok: true, status: 201, json: async () => ({ data: { id: "n9", name: "My IP", cidr: "198.51.100.7/32" } }) } as Response;
		return { ok: true, status: 200, json: async () => ({ data: { networks: [{ id: "n1", name: "Office", cidr: "203.0.113.0/24" }], you: { address: "198.51.100.7", cidr: "198.51.100.7/32" }, can: { manage } } }) } as Response;
	}) as unknown as typeof fetch;
});

describe("our networks editor", () => {
	it("adds the current address in one click", async () => {
		render(<OurNetworks />);
		expect(await screen.findByText("Office")).toBeTruthy();
		expect(screen.getByText(m.OURNET_MINE("198.51.100.7/32"))).toBeTruthy();
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.OURNET_ADD_MINE }));
		});
		await waitFor(() => expect(calls.some((c) => c.init?.method === "POST")).toBe(true));
		const post = calls.find((c) => c.init?.method === "POST")!;
		expect(JSON.parse(String(post.init!.body))).toEqual({ name: m.OURNET_MY_IP_NAME, cidr: "198.51.100.7/32" });
	});

	it("catches a bad network before sending it", async () => {
		render(<OurNetworks />);
		await screen.findByText("Office");
		fireEvent.change(screen.getByPlaceholderText(m.OURNET_NAME_PLACEHOLDER), { target: { value: "Lab" } });
		fireEvent.change(screen.getByPlaceholderText(m.OURNET_CIDR_PLACEHOLDER), { target: { value: "0.0.0.0/0" } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.OURNET_ADD }));
		});
		expect(screen.getByText(m.OURNET_CIDR_INVALID)).toBeTruthy();
		expect(calls.some((c) => c.init?.method === "POST")).toBe(false);
	});

	it("is read-only for a role that may not change it", async () => {
		manage = false;
		render(<OurNetworks />);
		expect(await screen.findByText(m.OURNET_READ_ONLY)).toBeTruthy();
		expect((screen.getByRole("button", { name: m.OURNET_ADD_MINE }) as HTMLButtonElement).disabled).toBe(true);
	});
});
