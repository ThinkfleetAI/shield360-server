/** @jest-environment jsdom */
import { act, render, screen } from "@testing-library/react";
import AppFlags, { mergeAppFlags } from "@/components/(playground)/feature-flags/app-flags";
import * as en from "@/constants/messages/en";

// SHIELD: feature flags — an app's Flags tab.

jest.mock("@/components/(playground)/feature-flags/api", () => ({
	FLAGS_URL: "/api/flags",
	useFlagData: () => [{ state: "ready", data: { canManage: false, flags: [
		{ id: "f1", key: "new-checkout", name: "New checkout", on: true, archived: false, appName: null },
		{ id: "f2", key: "dark-mode", name: "dark-mode", on: false, archived: false, appName: "orders" },
		{ id: "f3", key: "old", name: "old", on: false, archived: true, appName: "orders" },
	] } }, () => undefined],
}));
jest.mock("@/components/(playground)/feature-flags/variants-dialog", () => ({ __esModule: true, default: () => null }));

const evaluated = [{ key: "new-checkout", spans: 100, variations: [{ variation: "on", spans: 30, errorRate: 0.1, p95: 120, perMinute: 0.5 }, { variation: "off", spans: 70, errorRate: 0, p95: 90, perMinute: 1.2 }] }];

it("lists evaluated flags, then flags defined for the app but not evaluated (archived ones left out)", () => {
	const rows = mergeAppFlags(evaluated, [{ key: "new-checkout", appName: null, archived: false }, { key: "dark-mode", appName: "orders", archived: false }, { key: "x", appName: "billing", archived: false }, { key: "old", appName: "orders", archived: true }] as any, "orders");
	expect(rows.map((r) => [r.key, !!r.evaluated])).toEqual([["new-checkout", true], ["dark-mode", false]]);
});

it("shows each variation with its share, errors and p95, and the flag's state", async () => {
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { range: "24h", flags: evaluated } }) })) as unknown as typeof fetch;
	await act(async () => {
		render(<AppFlags service="orders" />);
	});
	expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe("/api/telemetry/services/flags?service=orders&range=24h");
	expect(screen.getByText("new-checkout")).toBeTruthy();
	expect(screen.getByText("30.0%")).toBeTruthy();
	expect(screen.getByText("10.00%").className).toContain("rose");
	expect(screen.getAllByText(en.APP_FLAGS_ON).length).toBe(1);
	expect(screen.getByText(en.APP_FLAGS_NOT_EVALUATED)).toBeTruthy();
});
