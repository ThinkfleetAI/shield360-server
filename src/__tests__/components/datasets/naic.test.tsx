/**
 * @jest-environment jsdom
 *
 * SHIELD: NAIC Exhibit D screens — the Exhibit D view (loading, empty, the 25
 * rows for a line of business, export links carrying the line, error with
 * retry), the data element editor (add a tag, save the whole list) and the
 * data dictionary (add a field, CSV import with its mode, read-only state).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Datasets from "@/components/(playground)/datasets/datasets";
import ExhibitD from "@/components/(playground)/datasets/exhibit-d";
import NaicElements from "@/components/(playground)/datasets/naic-elements";
import DataDictionary from "@/components/(playground)/datasets/data-dictionary";
import getMessage from "@/constants/messages";
import { buildExhibitD, type DataElementTag } from "@/lib/platform/datasets/naic";
import { summariseDatasets } from "@/lib/platform/datasets/types";
import { sampleDataset } from "../../../../test-support/datasets";

jest.mock("next/link", () => ({ __esModule: true, default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

const m = getMessage();
const NOW = new Date("2026-10-28T12:00:00.000Z");
const dataset = sampleDataset({ id: "ds_1", systems: [{ key: "model:pricing", name: "Pricing GLM" }] });
const TAG: DataElementTag = {
	id: "t1",
	datasetId: "ds_1",
	element: "insurance_risk_score",
	otherLabel: "",
	assetKey: "",
	uses: ["operational"],
	usage: "Rating factor",
	outputUse: "",
	internalSource: "",
	vendorName: "Credit bureau",
	vendorKey: null,
	linesOfBusiness: ["Personal Auto"],
};

type Route = (url: string, init?: RequestInit) => { ok?: boolean; body: unknown };
function serve(route: Route) {
	(global as any).fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const r = route(url, init);
		return { ok: r.ok ?? true, json: async () => r.body };
	});
}
const calls = () => ((global as any).fetch as jest.Mock).mock.calls.map((c) => ({ url: c[0] as string, method: (c[1] as RequestInit | undefined)?.method ?? "GET", body: (c[1] as RequestInit | undefined)?.body as string | undefined }));
const grid = (line: string | null, tags: DataElementTag[] = [TAG]) => ({ ...buildExhibitD({ datasets: [dataset], tags }, line, NOW), canExport: true });

describe("Exhibit D view", () => {
	it("shows the 25 rows, the systems relying on the data and export links carrying the line", async () => {
		serve((url) => ({ body: { data: grid(new URL(url, "http://x").searchParams.get("line")) } }));
		render(<ExhibitD />);
		expect(screen.getByText(m.NAIC_EXHIBIT_D_LOADING)).toBeTruthy();
		await screen.findByText("Credit bureau");
		expect(screen.getByText(m.NAIC_EXHIBIT_D_SUMMARY(1, 1))).toBeTruthy();
		expect(screen.getByText("Pricing GLM")).toBeTruthy();
		expect(screen.getAllByRole("row")).toHaveLength(26);
		fireEvent.change(screen.getByLabelText(m.NAIC_EXHIBIT_D_LINE), { target: { value: "Personal Auto" } });
		await waitFor(() => expect(calls().some((c) => c.url === "/api/data-gateway/datasets/exhibit-d?line=Personal%20Auto")).toBe(true));
		await waitFor(() => expect(screen.getByText(m.NAIC_EXHIBIT_D_EXPORT_CSV).closest("a")!.getAttribute("href")).toBe("/api/data-gateway/datasets/exhibit-d/export?format=csv&line=Personal%20Auto"));
	});

	it("says when no dataset records data elements, and hides exports without the permission", async () => {
		serve(() => ({ body: { data: { ...grid(null, []), canExport: false } } }));
		render(<ExhibitD />);
		await screen.findByText(m.NAIC_EXHIBIT_D_EMPTY);
		expect(screen.queryByText(m.NAIC_EXHIBIT_D_EXPORT_CSV)).toBeNull();
	});

	it("shows an error with retry", async () => {
		serve(() => ({ ok: false, body: { err: "boom" } }));
		render(<ExhibitD />);
		await screen.findByText(m.DATA_GATEWAY_RETRY);
	});

	it("is a view of the Datasets page", async () => {
		serve((url) => {
			if (url.startsWith("/api/data-gateway/datasets/exhibit-d")) return { body: { data: grid(null) } };
			if (url.startsWith("/api/data-gateway/datasets/suggestions")) return { body: { data: { suggestions: [], unavailable: [] } } };
			return { body: { data: { datasets: [dataset], summary: summariseDatasets([dataset]), people: {}, canManage: false, canExport: false, options: null } } };
		});
		render(<Datasets />);
		await screen.findByText("Support tickets 2025");
		fireEvent.click(screen.getByRole("tab", { name: m.NAIC_DATA_VIEW_EXHIBIT_D }));
		await screen.findByText("Credit bureau");
	});
});

describe("data elements", () => {
	it("adds a tag and saves the whole list", async () => {
		serve((_url, init) => {
			if (init?.method === "PUT") return { body: { data: { elements: JSON.parse(String(init.body)).elements.map((e: object, i: number) => ({ ...e, id: `t${i}`, datasetId: "ds_1" })) } } };
			return { body: { data: { elements: [TAG], systems: dataset.systems, vendors: [{ key: "vendor:acme", name: "Acme Data" }], canManage: true } } };
		});
		const changed = jest.fn();
		render(<NaicElements datasetId="ds_1" onChanged={changed} />);
		await screen.findByText("Credit bureau", { exact: false });
		fireEvent.click(screen.getByText(m.NAIC_DATA_ELEMENTS_ADD));
		fireEvent.change(screen.getByLabelText(m.NAIC_DATA_FIELD_ELEMENT), { target: { value: "weather" } });
		fireEvent.change(screen.getByLabelText(m.NAIC_DATA_FIELD_SYSTEM), { target: { value: "model:pricing" } });
		fireEvent.change(screen.getByLabelText(m.NAIC_DATA_FIELD_VENDOR_KEY), { target: { value: "vendor:acme" } });
		fireEvent.change(screen.getByLabelText(m.NAIC_DATA_FIELD_LINES, { exact: false }), { target: { value: "Homeowners, Personal Auto" } });
		fireEvent.click(screen.getByText(m.NAIC_DATA_DONE));
		expect(screen.getByText(m.NAIC_DATA_UNSAVED)).toBeTruthy();
		await act(async () => {
			fireEvent.click(screen.getByText(m.DATASETS_SAVE));
		});
		const put = calls().find((c) => c.method === "PUT")!;
		expect(put.url).toBe("/api/data-gateway/datasets/ds_1/elements");
		expect(JSON.parse(put.body!).elements[1]).toEqual({
			element: "weather",
			otherLabel: "",
			assetKey: "model:pricing",
			uses: ["operational"],
			usage: "",
			outputUse: "",
			internalSource: "",
			vendorName: "",
			vendorKey: "vendor:acme",
			linesOfBusiness: ["Homeowners", "Personal Auto"],
		});
		await screen.findByText(m.NAIC_DATA_ELEMENTS_SAVED);
		expect(changed).toHaveBeenCalled();
	});

	it("is read-only without the permission", async () => {
		serve(() => ({ body: { data: { elements: [], systems: [], vendors: [], canManage: false } } }));
		render(<NaicElements datasetId="ds_1" />);
		await screen.findByText(m.NAIC_DATA_ELEMENTS_EMPTY);
		expect(screen.queryByText(m.NAIC_DATA_ELEMENTS_ADD)).toBeNull();
	});
});

describe("data dictionary", () => {
	const field = { name: "dob", description: "Date of birth", dataType: "date", source: "Applications", element: "age_gender_ethnicity_race", sensitive: true };

	it("adds a field and saves the whole dictionary", async () => {
		serve((_url, init) => ({ body: { data: init?.method === "PUT" ? { fields: JSON.parse(String(init.body)).fields } : { fields: [field], canManage: true, canExport: true } } }));
		render(<DataDictionary datasetId="ds_1" />);
		await screen.findByText("dob");
		expect(screen.getByText(m.NAIC_DATA_DICT_EXPORT_CSV).closest("a")!.getAttribute("href")).toBe("/api/data-gateway/datasets/ds_1/fields/export?format=csv");
		fireEvent.change(screen.getAllByLabelText(m.NAIC_DATA_DICT_COL_NAME)[0], { target: { value: "zip" } });
		fireEvent.click(screen.getByText(m.NAIC_DATA_DICT_ADD));
		await act(async () => {
			fireEvent.click(screen.getByText(m.DATASETS_SAVE));
		});
		const put = calls().find((c) => c.method === "PUT")!;
		expect(JSON.parse(put.body!).fields.map((f: { name: string }) => f.name)).toEqual(["dob", "zip"]);
		await screen.findByText(m.NAIC_DATA_DICTIONARY_SAVED);
	});

	it("imports a CSV with the chosen mode", async () => {
		serve((_url, init) => ({ body: { data: init?.method === "POST" ? { fields: [field], imported: 1 } : { fields: [], canManage: true, canExport: false } } }));
		render(<DataDictionary datasetId="ds_1" />);
		await screen.findByText(m.NAIC_DATA_DICT_IMPORT);
		fireEvent.change(screen.getByLabelText(m.NAIC_DATA_DICT_IMPORT), { target: { value: "replace" } });
		const file = new File(["name\ndob\n"], "dictionary.csv", { type: "text/csv" });
		Object.defineProperty(file, "text", { value: async () => "name\ndob\n" });
		await act(async () => {
			fireEvent.change(screen.getByTestId("dictionary-csv"), { target: { files: [file] } });
		});
		await screen.findByText(m.NAIC_DATA_DICT_IMPORTED(1));
		const post = calls().find((c) => c.method === "POST")!;
		expect(JSON.parse(post.body!)).toEqual({ csv: "name\ndob\n", mode: "replace" });
	});

	it("shows the fields read-only without the permission", async () => {
		serve(() => ({ body: { data: { fields: [field], canManage: false, canExport: false } } }));
		render(<DataDictionary datasetId="ds_1" />);
		await screen.findByText("dob");
		expect(screen.queryByText(m.NAIC_DATA_DICT_ADD)).toBeNull();
		expect(screen.queryByText(m.NAIC_DATA_DICT_EXPORT_CSV)).toBeNull();
	});
});
