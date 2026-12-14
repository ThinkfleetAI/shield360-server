/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from "@testing-library/react";

// SHIELD: detections from logs — the rule builder offers the logs signal with
// its fields and groupings, and a sequence's "then at least" count.

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), useSearchParams: () => new URLSearchParams() }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/components/(playground)/alerts/parts", () => ({
	...jest.requireActual("@/components/(playground)/alerts/parts"),
	useScopeKey: () => "p1|",
}));
jest.mock("@/components/(playground)/analyst/suggestion-prefill", () => ({
	SuggestionBanner: () => null,
	useSuggestionPrefill: () => ({ state: "none" }),
}));
jest.mock("@/components/(playground)/compliance/change-control/api", () => ({
	commentModeOf: () => "off",
	notifyChangeControl: jest.fn(),
	useChangeControl: () => [{ state: "loading" }, jest.fn()],
}));
jest.mock("@/components/(playground)/compliance/change-control/parts", () => ({
	ChangeCommentField: () => null,
	ChangeControlBanner: () => null,
	commentMissing: () => false,
}));
// The catalogue, as the list route sends it (no SQL).
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import DetectionBuilder from "@/components/(playground)/rule-engine/detections/builder";
import { signalSummaries } from "@/lib/platform/detections/signals";

beforeEach(() => {
	const signals = signalSummaries().map((s) => ({ ...s, allowed: true }));
	global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: { rules: [], signals, canManage: true, canContain: false } }) })) as unknown as typeof fetch;
});

describe("the detection builder", () => {
	it("offers the logs signal with its fields and groupings", async () => {
		render(<DetectionBuilder ruleId={null} initialKind="threshold" />);
		const signal = (await screen.findAllByRole("combobox")).find((el) => within(el).queryByRole("option", { name: "Application and system logs" }));
		expect(signal).toBeTruthy();
		fireEvent.change(signal!, { target: { value: "logs" } });
		expect(screen.getAllByRole("option", { name: "Client address" }).length).toBeGreaterThan(0);
		fireEvent.click(screen.getByRole("button", { name: "Add filter" }));
		const field = screen.getByRole("combobox", { name: "Field" });
		for (const label of ["Failed sign-in", "Access denied", "Privileged action", "Credential in log (masked or exposed)", "Message template (masked, filter only)", "Log source", "HTTP status"]) {
			expect(within(field).getByRole("option", { name: label })).toBeTruthy();
		}
	});

	it("asks how many times a sequence's second step must follow", async () => {
		render(<DetectionBuilder ruleId={null} initialKind="sequence" />);
		expect(await screen.findByText("Then at least (times)")).toBeTruthy();
	});
});
