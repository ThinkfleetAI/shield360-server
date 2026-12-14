/** @jest-environment jsdom */
/**
 * SHIELD: content capture — captured contents on the security event page:
 * headers and a formatted body, credentials as tokens with Reveal; the
 * revealed value is shown once and gone when the dialog closes; nothing is
 * written to browser storage.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CapturedContentsView, { formatBody } from "@/components/(playground)/detections/captured-contents";
import type { CapturedContents } from "@/lib/security/event-replay/shared";

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

const TOKEN = "[token:fp_1a2b3c4d]";
const contents: CapturedContents = {
	requestId: "req-0001",
	method: "POST",
	path: "/login?next=/home",
	status: 401,
	request: { headers: [["authorization", `Bearer ${TOKEN}`], ["content-type", "application/json"]], body: '{"user":"ada","n":1}', contentType: "application/json", size: 20, truncated: false, omitted: "" },
	response: { headers: [], body: "", contentType: "image/png", size: 900, truncated: false, omitted: "binary" },
	credentials: [{ token: TOKEN, ref: "clcred000001", kind: "token" }],
};

const VALUE = ["revealed", "value", "for", "test"].join("-");

beforeEach(() => {
	(global as any).fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { kind: "token", token: TOKEN, value: VALUE } }) }));
});

it("formats JSON bodies and leaves others alone", () => {
	expect(formatBody('{"a":1}', "application/json")).toBe('{\n  "a": 1\n}');
	expect(formatBody("a=1&b=2", "application/x-www-form-urlencoded")).toBe("a=1&b=2");
	expect(formatBody("{broken", "application/json")).toBe("{broken");
});

it("shows the request's headers and body with credentials as tokens", () => {
	render(<CapturedContentsView contents={contents} side="request" />);
	expect(screen.getByTestId("captured-request").textContent).toContain("POST /login?next=/home");
	expect(screen.getByText(TOKEN)).toBeTruthy();
	expect(screen.getByText(/"user": "ada"/)).toBeTruthy();
	expect(screen.getByRole("button", { name: "Reveal" })).toBeTruthy();
});

it("says why a body is not shown", () => {
	render(<CapturedContentsView contents={contents} side="response" />);
	expect(screen.getByText("Not text, so only its type and size were kept.")).toBeTruthy();
	expect(screen.getByText("Status 401")).toBeTruthy();
});

it("reveals once with a reason, and forgets the value when closed", async () => {
	const setItem = jest.spyOn(Storage.prototype, "setItem");
	render(<CapturedContentsView contents={contents} side="request" />);
	fireEvent.click(screen.getByRole("button", { name: "Reveal" }));
	const submit = screen.getByRole("button", { name: "Reveal once" }) as HTMLButtonElement;
	expect(submit.disabled).toBe(true);
	fireEvent.change(screen.getByRole("textbox"), { target: { value: "confirming the replayed key" } });
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Reveal once" }));
	});
	await waitFor(() => expect(screen.getByTestId("revealed-credential").textContent).toBe(VALUE));
	const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
	expect(url).toBe("/api/app-security/captured-credentials/reveal");
	expect(JSON.parse(init.body)).toEqual({ ref: "clcred000001", reason: "confirming the replayed key" });
	expect(init.cache).toBe("no-store");
	fireEvent.click(screen.getByRole("button", { name: "Hide" }));
	await waitFor(() => expect(screen.queryByTestId("revealed-credential")).toBeNull());
	expect(document.body.textContent).not.toContain(VALUE);
	expect(setItem).not.toHaveBeenCalled();
});
