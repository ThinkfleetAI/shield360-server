/**
 * @jest-environment jsdom
 *
 * SHIELD: runtime protection retention on Settings → Data retention: the
 * organisation's periods and each environment's, read-only without the
 * permission, and a shorter period confirmed before it is applied.
 */
jest.mock("sonner", () => ({ toast: { success: jest.fn(), warning: jest.fn(), error: jest.fn() } }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h: Record<string, string>) => h }));

import { act, fireEvent, render, screen } from "@testing-library/react";
import RaspRetentionSettings, { type RaspRetentionView } from "@/components/(playground)/data-retention/rasp-retention-settings";
import getMessage from "@/constants/messages";

const m = getMessage();
const DAYS = { events: 400, components: 90, snippets: 30 };
const view = (over: Partial<RaspRetentionView> = {}) => ({
	raspRetention: {
		organisation: { events: null, components: null, snippets: null },
		organisationDays: DAYS,
		defaults: DAYS,
		max: { events: 3650, components: 3650, snippets: 30 },
		environments: [{ databaseConfigId: "cfg_a", name: "Production", projectName: "App", override: null, effective: DAYS }],
		...over,
	},
});

const fetchMock = jest.fn();
beforeEach(() => {
	jest.clearAllMocks();
	(global as any).fetch = fetchMock;
});
const answer = (status: number, json: unknown) => fetchMock.mockResolvedValueOnce({ status, json: async () => json });

describe("RaspRetentionSettings", () => {
	it("shows the organisation's periods and each environment's", () => {
		render(<RaspRetentionSettings view={view()} canEdit onSaved={jest.fn()} />);
		expect(screen.getByText(m.RASP_RETENTION_ORGANISATION(400, 90, 30))).toBeTruthy();
		expect(screen.getByText(m.RASP_RETENTION_ENV_EFFECTIVE(400, 90, 30))).toBeTruthy();
		expect((screen.getByLabelText(m.RASP_RETENTION_KIND_LABELS.snippets) as HTMLInputElement).max).toBe("30");
	});

	it("is read-only without the permission", () => {
		render(<RaspRetentionSettings view={view()} canEdit={false} onSaved={jest.fn()} />);
		expect(screen.queryByRole("button", { name: m.RASP_RETENTION_SAVE })).toBeNull();
		expect((screen.getByLabelText(m.RASP_RETENTION_KIND_LABELS.events) as HTMLInputElement).disabled).toBe(true);
	});

	it("confirms a shorter period before applying it", async () => {
		const onSaved = jest.fn();
		render(<RaspRetentionSettings view={view()} canEdit onSaved={onSaved} />);
		fireEvent.change(screen.getByLabelText(m.RASP_RETENTION_KIND_LABELS.events), { target: { value: "60" } });
		answer(409, { preview: { environments: [{ databaseConfigId: "cfg_a", name: "Production", projectName: "App", before: DAYS, after: { ...DAYS, events: 60 }, shortened: { events: 60 } }] } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.RASP_RETENTION_SAVE }));
		});
		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ events: 60, components: null, snippets: null });
		expect(screen.getByText(m.RASP_RETENTION_CONFIRM_TITLE)).toBeTruthy();
		expect(screen.getByText(m.RASP_RETENTION_SHORTENED(m.RASP_RETENTION_KIND_LABELS.events, 400, 60))).toBeTruthy();

		answer(200, { data: view({ organisation: { events: 60, components: null, snippets: null }, organisationDays: { ...DAYS, events: 60 } }) });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.RASP_RETENTION_CONFIRM_ACCEPT }));
		});
		expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ events: 60, components: null, snippets: null, confirm: true });
		expect(fetchMock.mock.calls[1][0]).toBe("/api/data-retention/rasp-retention");
		expect(onSaved).toHaveBeenCalled();
	});

	it("edits one environment's periods", async () => {
		render(<RaspRetentionSettings view={view()} canEdit onSaved={jest.fn()} />);
		fireEvent.click(screen.getByRole("button", { name: m.RASP_RETENTION_ENV_EDIT }));
		fireEvent.change(screen.getByLabelText(m.RASP_RETENTION_KIND_LABELS.components, { selector: "#rasp-retention-cfg_a-components" }), { target: { value: "14" } });
		answer(200, { data: view() });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.LOG_RETENTION_ENV_APPLY }));
		});
		expect(fetchMock.mock.calls[0][0]).toBe("/api/data-retention/environments/cfg_a/rasp-retention");
		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ events: null, components: 14, snippets: null });
	});
});
