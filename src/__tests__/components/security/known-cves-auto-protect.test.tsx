/**
 * @jest-environment jsdom
 *
 * SHIELD: virtual patching — the automatic protection switch on the
 * Vulnerabilities page: says what on and off mean, what the next run does
 * and which apps lack Edge or the SDK; switching sends off or monitor; it is
 * disabled for a reader, waits for a required comment, and shows a failure.
 */
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import AutoProtect, { type AutoProtectView } from "@/components/(playground)/security/known-cves/auto-protect";
import getMessage from "@/constants/messages";

const m = getMessage();
const VIEW: AutoProtectView = { mode: "monitor", pending: 3, missing: { notBehindEdge: ["servflo"], noSdk: ["docs"] } };

beforeEach(() => {
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { mode: "off" } }) })) as unknown as typeof fetch;
});

it("says what is on, what the next run does and which apps lack Edge or the SDK", () => {
	render(<AutoProtect auto={VIEW} canChange commentMode="off" onChanged={jest.fn()} />);
	expect(screen.getByText(m.KCVE_AUTO_ON)).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_AUTO_PENDING(3))).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_AUTO_NOT_BEHIND_EDGE("servflo"))).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_AUTO_NO_SDK("docs"))).toBeInTheDocument();
});

it("switches it off and reloads", async () => {
	const onChanged = jest.fn();
	render(<AutoProtect auto={VIEW} canChange commentMode="off" onChanged={onChanged} />);
	fireEvent.click(screen.getByRole("switch", { name: m.KCVE_AUTO_TITLE }));
	await waitFor(() => expect(onChanged).toHaveBeenCalled());
	const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
	expect(url).toBe("/api/security/virtual-patching/auto");
	expect(JSON.parse(init.body)).toEqual({ mode: "off" });
});

it("is off with its own text, disabled for a reader, and waits for a required comment", () => {
	const { rerender } = render(<AutoProtect auto={{ ...VIEW, mode: "off", pending: 0 }} canChange={false} commentMode="off" onChanged={jest.fn()} />);
	expect(screen.getByText(m.KCVE_AUTO_OFF)).toBeInTheDocument();
	expect(screen.getByRole("switch", { name: m.KCVE_AUTO_TITLE })).toBeDisabled();
	rerender(<AutoProtect auto={VIEW} canChange commentMode="required" onChanged={jest.fn()} />);
	expect(screen.getByRole("switch", { name: m.KCVE_AUTO_TITLE })).toBeDisabled();
	fireEvent.change(screen.getByLabelText(m.KCVE_AUTO_COMMENT), { target: { value: "Approved by security" } });
	expect(screen.getByRole("switch", { name: m.KCVE_AUTO_TITLE })).toBeEnabled();
});

it("shows why a switch failed", async () => {
	global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ err: "Frozen" }) })) as unknown as typeof fetch;
	render(<AutoProtect auto={VIEW} canChange commentMode="off" onChanged={jest.fn()} />);
	fireEvent.click(screen.getByRole("switch", { name: m.KCVE_AUTO_TITLE }));
	expect(await screen.findByText("Frozen")).toBeInTheDocument();
});
