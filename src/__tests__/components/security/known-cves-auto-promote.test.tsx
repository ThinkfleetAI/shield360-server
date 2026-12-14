/**
 * @jest-environment jsdom
 *
 * SHIELD: virtual patching — the opt-in promotion switch on the
 * Vulnerabilities page: says what on and off mean and what promotion did;
 * switching sends kev or off; it is disabled for a reader, waits for a
 * required comment, and shows a failure.
 */
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import AutoPromote, { type AutoPromoteView } from "@/components/(playground)/security/known-cves/auto-promote";
import getMessage from "@/constants/messages";

const m = getMessage();
const OFF: AutoPromoteView = { mode: "off", promoted: 0, demoted: 0 };

beforeEach(() => {
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { mode: "kev" } }) })) as unknown as typeof fetch;
});

it("is off by default with its own text, and switching it on sends kev and reloads", async () => {
	const onChanged = jest.fn();
	render(<AutoPromote promote={OFF} canChange commentMode="off" onChanged={onChanged} />);
	expect(screen.getByText(m.KCVE_PROMOTE_OFF)).toBeInTheDocument();
	expect(screen.getByRole("switch", { name: m.KCVE_PROMOTE_TITLE })).not.toBeChecked();
	fireEvent.click(screen.getByRole("switch", { name: m.KCVE_PROMOTE_TITLE }));
	await waitFor(() => expect(onChanged).toHaveBeenCalled());
	const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
	expect(url).toBe("/api/security/virtual-patching/auto-promote");
	expect(init.method).toBe("PUT");
	expect(JSON.parse(init.body)).toEqual({ mode: "kev" });
});

it("explains what on does and shows what promotion did", () => {
	render(<AutoPromote promote={{ mode: "kev", promoted: 2, demoted: 1 }} canChange commentMode="off" onChanged={jest.fn()} />);
	expect(screen.getByText(m.KCVE_PROMOTE_ON)).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_PROMOTE_STATUS(2, 1))).toBeInTheDocument();
});

it("is disabled for a reader and waits for a required comment", () => {
	const { rerender } = render(<AutoPromote promote={OFF} canChange={false} commentMode="off" onChanged={jest.fn()} />);
	expect(screen.getByRole("switch", { name: m.KCVE_PROMOTE_TITLE })).toBeDisabled();
	rerender(<AutoPromote promote={OFF} canChange commentMode="required" onChanged={jest.fn()} />);
	expect(screen.getByRole("switch", { name: m.KCVE_PROMOTE_TITLE })).toBeDisabled();
	fireEvent.change(screen.getByLabelText(m.KCVE_AUTO_COMMENT), { target: { value: "Approved by security" } });
	expect(screen.getByRole("switch", { name: m.KCVE_PROMOTE_TITLE })).toBeEnabled();
});

it("shows why a switch failed", async () => {
	global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ err: "Frozen" }) })) as unknown as typeof fetch;
	render(<AutoPromote promote={OFF} canChange commentMode="off" onChanged={jest.fn()} />);
	fireEvent.click(screen.getByRole("switch", { name: m.KCVE_PROMOTE_TITLE }));
	expect(await screen.findByText("Frozen")).toBeInTheDocument();
});
