/**
 * @jest-environment jsdom
 *
 * SHIELD: feature flags — the page's loading, empty, forbidden, error and
 * read-only states; search and the state filter; a toggle that asks first
 * and then sends exactly the switch; and rollout sliders that must add up to
 * 100% before a flag can be saved.
 */
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/components/(playground)/nav-eyebrow", () => ({ __esModule: true, default: ({ fallback }: { fallback: string }) => <>{fallback}</> }));
jest.mock("@/components/(playground)/compliance/change-control/api", () => ({
	useChangeControl: () => [{ state: "loading" }, jest.fn()],
	commentModeOf: () => "off",
	notifyChangeControl: jest.fn(),
}));
jest.mock("@/components/(playground)/compliance/change-control/parts", () => ({
	ChangeControlBanner: () => null,
	ChangeCommentField: () => null,
	commentMissing: () => false,
}));
const loadHolder: { load: any; reload: jest.Mock } = { load: { state: "loading" }, reload: jest.fn() };
const changeMock = jest.fn();
jest.mock("@/components/(playground)/feature-flags/api", () => ({
	...jest.requireActual("@/components/(playground)/feature-flags/api"),
	useFlagData: () => [loadHolder.load, loadHolder.reload],
	flagChange: (...args: unknown[]) => changeMock(...args),
}));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import FeatureFlagsPage from "@/components/(playground)/feature-flags/flags-page";
import { ExperimentResultView } from "@/components/(playground)/feature-flags/experiments-panel";
import ServeEditor, { evenRollout, rolloutTotal, serveValid } from "@/components/(playground)/feature-flags/serve-editor";
import getMessage from "@/constants/messages";
import type { FlagView } from "@/lib/platform/flags/types";

const m = getMessage();

const flag = (patch: Partial<FlagView> = {}): FlagView => ({
	id: "flag1",
	key: "new-checkout",
	name: "New checkout",
	description: "",
	type: "boolean",
	variations: [
		{ key: "on", value: true },
		{ key: "off", value: false },
	],
	offVariation: "off",
	on: false,
	rules: [],
	fallthrough: { variation: "on" },
	archived: false,
	appName: null,
	version: 1,
	createdAt: "2026-10-29T10:00:00Z",
	updatedAt: "2026-10-29T10:00:00Z",
	...patch,
});

// Radix's slider measures itself; jsdom has no ResizeObserver.
(global as any).ResizeObserver = class {
	observe() {}
	unobserve() {}
	disconnect() {}
};

beforeEach(() => {
	changeMock.mockReset();
	loadHolder.reload.mockReset();
});

describe("the flags page", () => {
	it("shows loading, error, forbidden and empty states", () => {
		loadHolder.load = { state: "loading" };
		const { rerender } = render(<FeatureFlagsPage />);
		expect(screen.getByText(m.ALERTS_LOADING)).toBeTruthy();
		loadHolder.load = { state: "error", message: "Down" };
		rerender(<FeatureFlagsPage />);
		expect(screen.getByText("Down")).toBeTruthy();
		loadHolder.load = { state: "forbidden", message: "No access" };
		rerender(<FeatureFlagsPage />);
		expect(screen.getByText("No access")).toBeTruthy();
		loadHolder.load = { state: "ready", data: { flags: [], canManage: true } };
		rerender(<FeatureFlagsPage />);
		expect(screen.getByText(m.FLAGS_EMPTY)).toBeTruthy();
		expect(screen.getAllByText(m.FLAGS_NEW).length).toBeGreaterThan(0);
	});

	it("is read-only without the manage permission", () => {
		loadHolder.load = { state: "ready", data: { flags: [flag()], canManage: false } };
		render(<FeatureFlagsPage />);
		expect(screen.getByText(m.ALERTS_READ_ONLY)).toBeTruthy();
		expect(screen.queryByText(m.FLAGS_NEW)).toBeNull();
		expect((screen.getByRole("switch", { name: m.FLAGS_TOGGLE_LABEL("new-checkout") }) as HTMLButtonElement).disabled).toBe(true);
	});

	it("searches and filters by state, hiding archived flags by default", () => {
		loadHolder.load = {
			state: "ready",
			data: { flags: [flag(), flag({ id: "f2", key: "old-banner", name: "Old banner", archived: true }), flag({ id: "f3", key: "pricing-v2", name: "Pricing", on: true, appName: "web" })], canManage: true },
		};
		render(<FeatureFlagsPage />);
		expect(screen.queryByText("old-banner")).toBeNull();
		fireEvent.change(screen.getByLabelText(m.FLAGS_FILTER_STATE), { target: { value: "archived" } });
		expect(screen.getByText("old-banner")).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.FLAGS_FILTER_STATE), { target: { value: "on" } });
		expect(screen.getByText("pricing-v2")).toBeTruthy();
		expect(screen.queryByText("new-checkout")).toBeNull();
		fireEvent.change(screen.getByLabelText(m.FLAGS_FILTER_STATE), { target: { value: "all" } });
		fireEvent.change(screen.getByLabelText(m.FLAGS_SEARCH), { target: { value: "checkout" } });
		expect(screen.getByText("new-checkout")).toBeTruthy();
		expect(screen.queryByText("pricing-v2")).toBeNull();
		fireEvent.change(screen.getByLabelText(m.FLAGS_SEARCH), { target: { value: "zzz" } });
		expect(screen.getByText(m.FLAGS_EMPTY_FILTERED)).toBeTruthy();
	});

	it("asks before switching a flag, then sends only the switch", async () => {
		loadHolder.load = { state: "ready", data: { flags: [flag()], canManage: true } };
		changeMock.mockResolvedValue({ data: null, submitted: false });
		render(<FeatureFlagsPage />);
		fireEvent.click(screen.getByRole("switch", { name: m.FLAGS_TOGGLE_LABEL("new-checkout") }));
		expect(changeMock).not.toHaveBeenCalled();
		expect(screen.getByText(m.FLAGS_TURN_ON_TITLE("new-checkout"))).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.FLAGS_TURN_ON }));
		await waitFor(() => expect(changeMock).toHaveBeenCalledWith("/api/flags/flag1/toggle", "POST", { on: true }));
		await waitFor(() => expect(loadHolder.reload).toHaveBeenCalled());
	});
});

describe("rollouts in the editor", () => {
	const variations = [
		{ key: "a", label: "A" },
		{ key: "b", label: "B" },
		{ key: "c", label: "C" },
	];

	it("splits evenly to exactly 100%", () => {
		const serve = evenRollout(variations);
		expect(rolloutTotal(serve)).toBe(100000);
		expect(serveValid(serve, variations)).toBe(true);
		expect(serveValid({ rollout: { weights: [{ variation: "a", weight: 60000 }, { variation: "b", weight: 30000 }] } }, variations)).toBe(false);
		expect(serveValid({ variation: "z" }, variations)).toBe(false);
	});

	it("says when the percentages do not add up to 100%", () => {
		const onChange = jest.fn();
		const { rerender } = render(<ServeEditor idPrefix="t" value={evenRollout(variations)} variations={variations} onChange={onChange} />);
		expect(screen.getByText(m.FLAGS_ROLLOUT_TOTAL_OK)).toBeTruthy();
		fireEvent.change(screen.getByLabelText("A"), { target: { value: "50" } });
		expect(onChange).toHaveBeenCalledWith({ rollout: { weights: [{ variation: "a", weight: 50000 }, { variation: "b", weight: 33333 }, { variation: "c", weight: 33333 }] } });
		rerender(<ServeEditor idPrefix="t" value={onChange.mock.calls[0][0]} variations={variations} onChange={onChange} />);
		expect(screen.getByRole("alert").textContent).toBe(m.FLAGS_ROLLOUT_TOTAL_WRONG(116.666));
	});
});

describe("AI presets, segments, schedules and experiments", () => {
	it("starts a model switch, a prompt version or a kill switch from a preset", () => {
		loadHolder.load = { state: "ready", data: { flags: [], canManage: true } };
		render(<FeatureFlagsPage />);
		fireEvent.click(screen.getAllByText(m.FLAGS_NEW)[0]);
		fireEvent.change(screen.getByDisplayValue(m.FLAGS_PRESET_LABELS.blank), { target: { value: "model" } });
		expect(screen.getByDisplayValue("openai/gpt-4o")).toBeTruthy();
		expect(screen.getByDisplayValue("openai/gpt-4o-mini")).toBeTruthy();
		fireEvent.change(screen.getByDisplayValue(m.FLAGS_PRESET_LABELS.model), { target: { value: "kill" } });
		expect(screen.getByDisplayValue(m.FLAGS_PRESET_KILL_LIVE)).toBeTruthy();
		fireEvent.change(screen.getByDisplayValue(m.FLAGS_PRESET_LABELS.kill), { target: { value: "prompt" } });
		fireEvent.change(screen.getByLabelText(m.FLAGS_PRESET_PROMPT_NAME), { target: { value: "support-reply" } });
		expect((screen.getAllByLabelText(m.FLAGS_VARIATION_VALUE)[0] as HTMLTextAreaElement).value).toContain('"name": "support-reply"');
	});

	it("fixes the attribute of a segment condition", () => {
		loadHolder.load = { state: "ready", data: { flags: [], canManage: true } };
		render(<FeatureFlagsPage />);
		fireEvent.click(screen.getAllByText(m.FLAGS_NEW)[0]);
		fireEvent.click(screen.getByText(m.FLAGS_RULE_ADD));
		fireEvent.change(screen.getByLabelText(m.FLAGS_CONDITION_OPERATOR), { target: { value: "in_segment" } });
		const attribute = screen.getByLabelText(m.FLAGS_CONDITION_ATTRIBUTE) as HTMLInputElement;
		expect(attribute.value).toBe("segment");
		expect(attribute.disabled).toBe(true);
		fireEvent.change(screen.getByLabelText(m.FLAGS_CONDITION_OPERATOR), { target: { value: "in" } });
		expect((screen.getByLabelText(m.FLAGS_CONDITION_ATTRIBUTE) as HTMLInputElement).value).toBe("");
	});

	it("switches between sections, each with its own states", () => {
		loadHolder.load = { state: "ready", data: { flags: [flag()], canManage: true, segments: [], schedules: [], automations: [], experiments: [], options: { budgets: [], detectionRules: [] } } };
		render(<FeatureFlagsPage />);
		fireEvent.click(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.segments }));
		expect(screen.getByText(m.FLAGS_SEGMENTS_EMPTY)).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.schedules }));
		expect(screen.getByText(m.FLAGS_SCHEDULES_EMPTY)).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.automations }));
		expect(screen.getByText(m.FLAGS_AUTOMATIONS_EMPTY)).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.experiments }));
		expect(screen.getByText(m.FLAGS_EXPERIMENTS_EMPTY)).toBeTruthy();
		loadHolder.load = { state: "error", message: "Down" };
		fireEvent.click(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.segments }));
		expect(screen.getByText("Down")).toBeTruthy();
	});

	it("says why schedules, automations and experiments wait for a flag, and opens the editor to create one", () => {
		loadHolder.load = { state: "ready", data: { flags: [flag({ archived: true })], canManage: true, schedules: [], automations: [], experiments: [], options: { budgets: [], detectionRules: [] } } };
		render(<FeatureFlagsPage />);
		fireEvent.click(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.schedules }));
		expect(screen.getByText(m.FLAGS_NEEDS_FLAG.schedules)).toBeTruthy();
		expect((screen.getByText(m.FLAGS_SCHEDULE_NEW).closest("button") as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.automations }));
		expect(screen.getByText(m.FLAGS_NEEDS_FLAG.automations)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.FLAGS_NEEDS_FLAG_CREATE }));
		// The new-flag editor opens over the Flags tab (the modal hides the rest from the accessibility tree).
		expect(screen.getByRole("dialog")).toBeTruthy();
		expect(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.flags, hidden: true }).getAttribute("aria-selected")).toBe("true");
	});

	it("shows no such note once there is a flag", () => {
		loadHolder.load = { state: "ready", data: { flags: [flag()], canManage: true, schedules: [] } };
		render(<FeatureFlagsPage />);
		fireEvent.click(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.schedules }));
		expect(screen.queryByText(m.FLAGS_NEEDS_FLAG.schedules)).toBeNull();
	});

	it("schedules a ramp with steps sent as times and actions", async () => {
		loadHolder.load = { state: "ready", data: { flags: [flag()], canManage: true, schedules: [] } };
		changeMock.mockResolvedValue({ data: null, submitted: false });
		render(<FeatureFlagsPage />);
		fireEvent.click(screen.getByRole("tab", { name: m.FLAGS_SECTION_LABELS.schedules }));
		fireEvent.click(screen.getByText(m.FLAGS_SCHEDULE_NEW));
		fireEvent.click(screen.getByRole("button", { name: m.FLAGS_SCHEDULE_CREATE }));
		await waitFor(() => expect(changeMock).toHaveBeenCalledWith("/api/flags/schedules", "POST", expect.objectContaining({ flagId: "flag1", steps: [expect.objectContaining({ action: { kind: "serve", variation: "on" } })] })));
	});

	it("says when an experiment has too little data, and shows no p-value", () => {
		const result = {
			experiment: { id: "e1", flagId: "flag1", flagKey: "new-checkout", name: "Exp", hypothesis: "", metric: { kind: "error_rate", direction: "decrease" }, controlVariation: "off", minSample: 100, status: "running", startedAt: "2026-10-29T10:00:00Z", stoppedAt: null, createdBy: null },
			test: "two_proportion_z",
			alpha: 0.05,
			from: "2026-10-29T10:00:00Z",
			to: "2026-10-29T12:00:00Z",
			sufficient: false,
			arms: [
				{ variation: "off", n: 40, estimate: 0.1, ci: [0.04, 0.23], difference: null, differenceCi: null, pValue: null, significant: false, better: null, sufficient: false },
				{ variation: "on", n: 41, estimate: 0.05, ci: [0.01, 0.16], difference: null, differenceCi: null, pValue: null, significant: false, better: null, sufficient: false },
			],
		} as any;
		render(<ExperimentResultView result={result} />);
		expect(screen.getByRole("status").textContent).toBe(m.FLAGS_EXPERIMENT_INSUFFICIENT(100));
		expect(screen.getByText(m.FLAGS_VERDICT_INSUFFICIENT)).toBeTruthy();
		expect(screen.getByText("10.00%")).toBeTruthy();
	});
});
