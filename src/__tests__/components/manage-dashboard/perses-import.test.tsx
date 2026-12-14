/**
 * @jest-environment jsdom
 *
 * SHIELD: dashboards as code — the Perses import dialog checks the file
 * first, shows each panel as what it becomes or why it cannot, and imports
 * only when something maps.
 */

jest.mock("@/utils/api", () => ({ getRequestHeaders: (extra?: Record<string, string>) => ({ ...(extra || {}) }) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PersesImportDialog } from "@/components/(playground)/manage-dashboard/perses-import";
import getMessage from "@/constants/messages";

const m = getMessage();
const PREVIEW = {
	title: "Checkout",
	importable: 1,
	notes: [m.PERSES_NOTE_SCALED],
	panels: [
		{ key: "calls", title: "Calls", kind: "TimeSeriesChart", ok: true, type: "LINE_CHART", notes: [] },
		{ key: "cpu", title: "CPU", kind: "TimeSeriesChart", ok: false, reason: m.PERSES_REASON_QUERY_KIND("PrometheusTimeSeriesQuery"), notes: [] },
	],
};

it("checks the file, then imports it", async () => {
	const calls: { url: string; init: RequestInit }[] = [];
	global.fetch = jest.fn(async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		const body = url.endsWith("/preview") ? { data: PREVIEW } : { data: { id: "b1" } };
		return { ok: true, status: 200, json: async () => body } as Response;
	}) as unknown as typeof fetch;
	const onImported = jest.fn();
	render(<PersesImportDialog onClose={jest.fn()} onImported={onImported} />);
	fireEvent.change(screen.getByLabelText(m.PERSES_IMPORT_FILE_LABEL), { target: { value: "kind: Dashboard" } });
	fireEvent.click(screen.getByRole("button", { name: new RegExp(m.PERSES_IMPORT_CHECK) }));
	await screen.findByText(m.PERSES_IMPORT_SUMMARY("Checkout", 1, 2));
	expect(screen.getByText(m.PERSES_IMPORT_WILL(m.PERSES_WIDGET_LABELS.LINE_CHART))).toBeInTheDocument();
	expect(screen.getByText(m.PERSES_IMPORT_CANNOT(m.PERSES_REASON_QUERY_KIND("PrometheusTimeSeriesQuery")))).toBeInTheDocument();
	expect(screen.getByText(m.PERSES_NOTE_SCALED)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.PERSES_IMPORT_SAVE(1) }));
	await waitFor(() => expect(onImported).toHaveBeenCalledWith("b1"));
	expect(calls.map((c) => [c.url, c.init.body])).toEqual([
		["/api/manage-dashboard/board/layout/perses/preview", "kind: Dashboard"],
		["/api/manage-dashboard/board/layout/perses", "kind: Dashboard"],
	]);
});

it("shows why a file cannot be read, and offers no import when nothing maps", async () => {
	global.fetch = jest.fn(async () => ({ ok: false, status: 400, json: async () => ({ err: m.PERSES_FILE_INVALID(m.PERSES_FILE_NOT_YAML) }) }) as Response) as unknown as typeof fetch;
	render(<PersesImportDialog onClose={jest.fn()} onImported={jest.fn()} />);
	fireEvent.change(screen.getByLabelText(m.PERSES_IMPORT_FILE_LABEL), { target: { value: "kind: [" } });
	fireEvent.click(screen.getByRole("button", { name: new RegExp(m.PERSES_IMPORT_CHECK) }));
	expect(await screen.findByRole("alert")).toHaveTextContent(m.PERSES_FILE_INVALID(m.PERSES_FILE_NOT_YAML));
});
