/**
 * @jest-environment jsdom
 *
 * SHIELD: alerts as code — the Prometheus import dialog: the file is checked
 * first, each rule shows what it imports as or why it cannot, only rules that
 * map can be picked, and import sends the file with the picked numbers.
 */

jest.mock("@/utils/api", () => ({ getRequestHeaders: (extra?: Record<string, string>) => ({ ...(extra || {}) }) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PrometheusImportDialog } from "@/components/(playground)/alerts/prometheus-rules";
import getMessage from "@/constants/messages";

const m = getMessage();

const PREVIEW = {
	importable: 1,
	items: [
		{ index: 0, group: "g", alert: "CheckoutErrors", ok: true, name: "CheckoutErrors", type: "span_health", summary: "Error rate > 5% over 5m", notes: ["for: 2m becomes 8 breaching readings in a row (one about every 15 s)."] },
		{ index: 1, group: "g", alert: "InstanceDown", ok: false, notes: [], reason: m.PROM_REASON_COMPARISON },
	],
};

it("checks the file, then imports only the picked rules that map", async () => {
	const calls: { url: string; init: RequestInit }[] = [];
	global.fetch = jest.fn(async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		const body = url.endsWith("/preview") ? { data: PREVIEW } : { data: { created: [{ index: 0, id: "r1", name: "CheckoutErrors" }], failed: [] } };
		return { ok: true, status: 200, json: async () => body } as Response;
	}) as unknown as typeof fetch;
	const onImported = jest.fn();
	const onClose = jest.fn();
	render(<PrometheusImportDialog onClose={onClose} onImported={onImported} />);

	expect(screen.getByRole("button", { name: new RegExp(m.PROM_IMPORT_CHECK) })).toBeDisabled();
	fireEvent.change(screen.getByLabelText(m.PROM_IMPORT_FILE_LABEL), { target: { value: "groups: []" } });
	fireEvent.click(screen.getByRole("button", { name: new RegExp(m.PROM_IMPORT_CHECK) }));

	await screen.findByText(m.PROM_IMPORT_WILL("Error rate > 5% over 5m"));
	expect(calls[0]).toMatchObject({ url: "/api/alerting/rules/prometheus/preview", init: { method: "POST", body: "groups: []" } });
	expect(screen.getByText(m.PROM_IMPORT_CANNOT(m.PROM_REASON_COMPARISON))).toBeInTheDocument();
	expect(screen.getByText(PREVIEW.items[0].notes[0])).toBeInTheDocument();
	expect(screen.getByLabelText(m.PROM_IMPORT_SELECT("CheckoutErrors"))).toBeChecked();
	expect(screen.getByLabelText(m.PROM_IMPORT_SELECT("InstanceDown"))).toBeDisabled();

	fireEvent.click(screen.getByRole("button", { name: m.PROM_IMPORT_SAVE(1) }));
	await waitFor(() => expect(onImported).toHaveBeenCalled());
	expect(calls[1].url).toBe("/api/alerting/rules/prometheus");
	expect(JSON.parse(String(calls[1].init.body))).toEqual({ yaml: "groups: []", indexes: [0] });
	expect(onClose).toHaveBeenCalled();
});

it("shows why a file cannot be read", async () => {
	global.fetch = jest.fn(async () => ({ ok: false, status: 400, json: async () => ({ err: m.PROM_FILE_INVALID(m.PROM_FILE_NOT_YAML) }) }) as Response) as unknown as typeof fetch;
	render(<PrometheusImportDialog onClose={jest.fn()} onImported={jest.fn()} />);
	fireEvent.change(screen.getByLabelText(m.PROM_IMPORT_FILE_LABEL), { target: { value: "groups: [" } });
	fireEvent.click(screen.getByRole("button", { name: new RegExp(m.PROM_IMPORT_CHECK) }));
	expect(await screen.findByRole("alert")).toHaveTextContent(m.PROM_FILE_INVALID(m.PROM_FILE_NOT_YAML));
});
