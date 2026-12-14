/**
 * @jest-environment jsdom
 *
 * SHIELD: dataset registry — Govern → Datasets: loading, error with retry,
 * empty, the list with what each dataset lacks, the read-only state, export
 * links carrying the filters, one dataset's detail with its steps, and a
 * suggestion opening the form prefilled.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Datasets from "@/components/(playground)/datasets/datasets";
import getMessage from "@/constants/messages";
import { summariseDatasets } from "@/lib/platform/datasets/types";
import { sampleDataset } from "../../../../test-support/datasets";

jest.mock("next/link", () => ({ __esModule: true, default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

const m = getMessage();
const rows = [sampleDataset(), sampleDataset({ id: "ds_2", name: "Eval set", purpose: "evaluation", usage: "evaluates", status: "proposed", ownerUserId: null, license: "" })];
const list = (patch: Record<string, unknown> = {}) => ({ datasets: rows, summary: summariseDatasets(rows), people: { user_owner: "Olive Owner", user_a: "Ana", user_b: "Ben" }, canManage: true, canExport: true, options: null, ...patch });
const suggestion = {
	sourceId: "database:pinecone",
	source: { type: "database", name: "pinecone" },
	purpose: "rag",
	reason: "vector_store",
	consumers: ["rag-api"],
	events: 40,
	lastSeen: "2026-10-04T00:00:00.000Z",
};

type Route = (url: string, init?: RequestInit) => { ok?: boolean; body: unknown };
function serve(route: Route) {
	(global as any).fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const r = route(url, init);
		return { ok: r.ok ?? true, json: async () => r.body };
	});
}
const calls = () => ((global as any).fetch as jest.Mock).mock.calls.map((c) => [c[0] as string, (c[1] as RequestInit | undefined)?.method ?? "GET"]);

const defaults: Route = (url) => {
	if (url.startsWith("/api/data-gateway/datasets/suggestions")) return { body: { data: { suggestions: [suggestion], unavailable: [] } } };
	if (url.startsWith("/api/data-gateway/datasets/ds_new")) return { body: { data: { dataset: sampleDataset({ id: "ds_new", name: "pinecone", status: "proposed" }), events: [], people: {}, actions: [], canManage: true } } };
	if (url.startsWith("/api/data-gateway/datasets/ds_2")) return { body: { data: { dataset: rows[1], events: [{ id: "e1", action: "create", fromStatus: null, toStatus: "proposed", changed: [], actorUserId: "user_a", createdAt: "2026-09-01T00:00:00.000Z" }], people: { user_a: "Ana" }, actions: ["retire"], canManage: true } } };
	if (url.startsWith("/api/data-gateway/datasets?options=1")) return { body: { data: list({ options: { systems: [{ key: "otel:support", name: "Support bot", type: "application" }], tables: ["tickets"], members: [{ id: "user_owner", name: "Olive Owner" }] } }) } };
	return { body: { data: list() } };
};

describe("Datasets", () => {
	it("shows loading, then the list with its summary, what each lacks, and export links", async () => {
		serve(defaults);
		render(<Datasets />);
		expect(screen.getByText(m.DATASETS_LOADING)).toBeTruthy();
		await screen.findByText("Support tickets 2025");
		expect(screen.getByText(m.DATASETS_SUMMARY(2, 1, 1, 1, 1))).toBeTruthy();
		expect(screen.getByText(m.DATASETS_COMPLETE)).toBeTruthy();
		expect(screen.getAllByText(m.DATASET_MISSING_LABELS.license).length).toBeGreaterThan(0);
		expect(screen.getByText("Olive Owner")).toBeTruthy();
		expect(screen.getByText(m.DATASETS_EXPORT_CSV).closest("a")!.getAttribute("href")).toBe("/api/data-gateway/datasets/export?format=csv");
	});

	it("carries a filter into the request and the export", async () => {
		serve(defaults);
		render(<Datasets />);
		await screen.findByText("Support tickets 2025");
		await act(async () => {
			fireEvent.change(screen.getByLabelText(m.DATASETS_FILTER_STATUS), { target: { value: "proposed" } });
		});
		await waitFor(() => expect(calls().some(([u]) => u === "/api/data-gateway/datasets?status=proposed")).toBe(true));
		expect(screen.getByText(m.DATASETS_EXPORT_JSON).closest("a")!.getAttribute("href")).toBe("/api/data-gateway/datasets/export?format=json&status=proposed");
	});

	it("says when nothing is registered", async () => {
		serve((url, init) => (url.includes("suggestions") ? defaults(url, init) : { body: { data: list({ datasets: [], summary: summariseDatasets([]) }) } }));
		render(<Datasets />);
		expect(await screen.findByText(m.DATASETS_EMPTY)).toBeTruthy();
	});

	it("shows the error and retries", async () => {
		let fail = true;
		serve((url, init) => (fail && !url.includes("suggestions") ? { ok: false, body: { err: "Boom" } } : defaults(url, init)));
		render(<Datasets />);
		expect(await screen.findByText("Boom")).toBeTruthy();
		fail = false;
		await act(async () => {
			fireEvent.click(screen.getByText(m.DATA_GATEWAY_RETRY));
		});
		expect(await screen.findByText("Support tickets 2025")).toBeTruthy();
	});

	it("is read only without the manage permission, and hides the export without the export permission", async () => {
		serve((url, init) => (url.includes("suggestions") ? defaults(url, init) : { body: { data: list({ canManage: false, canExport: false }) } }));
		render(<Datasets />);
		await screen.findByText("Support tickets 2025");
		expect(screen.getByText(m.DATASETS_READ_ONLY)).toBeTruthy();
		expect(screen.queryByText(m.DATASETS_NEW)).toBeNull();
		expect(screen.queryByText(m.DATASETS_EXPORT_CSV)).toBeNull();
		expect(await screen.findByText("pinecone")).toBeTruthy();
		expect(screen.queryByText(m.DATASETS_REGISTER)).toBeNull();
	});

	it("opens a dataset's detail with its history and the steps open to the caller, and retires it", async () => {
		serve(defaults);
		render(<Datasets />);
		const row = await screen.findByText("Eval set");
		await act(async () => {
			fireEvent.click(row);
		});
		expect(await screen.findByText(m.DATASETS_HISTORY)).toBeTruthy();
		expect(screen.getByText(m.DATASETS_SELF_APPROVAL_HINT)).toBeTruthy();
		expect(screen.queryByText(m.DATASETS_ACTIONS.approve)).toBeNull();
		await act(async () => {
			fireEvent.click(screen.getByText(m.DATASETS_ACTIONS.retire));
		});
		await waitFor(() => expect(calls()).toContainEqual(["/api/data-gateway/datasets/ds_2", "POST"]));
		const step = ((global as any).fetch as jest.Mock).mock.calls.find((c) => c[1]?.method === "POST");
		expect(JSON.parse(step[1].body)).toEqual({ action: "retire" });
	});

	it("opens the form prefilled from a suggestion and registers the dataset", async () => {
		serve((url, init) => (init?.method === "POST" ? { body: { data: sampleDataset({ id: "ds_new", name: "pinecone", status: "proposed" }) } } : defaults(url, init)));
		render(<Datasets />);
		const register = await screen.findByText(m.DATASETS_REGISTER);
		await act(async () => {
			fireEvent.click(register);
		});
		expect((screen.getByLabelText(m.DATASETS_FIELD_NAME) as HTMLInputElement).value).toBe("pinecone");
		await screen.findByText(m.DATASETS_FIELD_SYSTEMS_HINT);
		await act(async () => {
			fireEvent.click(screen.getByText(m.DATASETS_SAVE));
		});
		const post = ((global as any).fetch as jest.Mock).mock.calls.find((c) => c[0] === "/api/data-gateway/datasets" && c[1]?.method === "POST");
		expect(JSON.parse(post[1].body)).toMatchObject({ name: "pinecone", purpose: "rag", lineageSources: ["database:pinecone"], ownerUserId: null });
		expect(await screen.findByText(m.DATASETS_SAVED)).toBeTruthy();
	});
});
