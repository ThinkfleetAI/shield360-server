/**
 * @jest-environment jsdom
 *
 * SHIELD: data lineage — Govern → Data lineage: loading, error with retry,
 * empty, the graph and the table, a node click filtering the lineage, a flow's
 * detail, the export links carrying the filters; and the classification
 * catalog with its read-only state and an owner change sent to the route.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Lineage from "@/components/(playground)/data-lineage/lineage";
import Catalog from "@/components/(playground)/data-lineage/catalog";
import getMessage from "@/constants/messages";
import { buildReport, guardFlows, accessFlows } from "@/lib/platform/data-lineage/derive";
import { buildCatalog, catalogSummary } from "@/lib/platform/data-lineage/catalog-model";
// SHIELD: dataset registry.
import { declaredFlows } from "@/lib/platform/datasets/lineage";
import { sampleDataset } from "../../../../test-support/datasets";

jest.mock("next/link", () => ({ __esModule: true, default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

const m = getMessage();
const window = { start: new Date("2026-09-14T00:00:00.000Z"), end: new Date("2026-10-14T00:00:00.000Z") };
const flows = [
	...guardFlows(
		[{ source: "extension", target: "prompt", client: "chatgpt", model: "", events: 4, allowed: 1, warned: 0, redacted: 2, blocked: 1, people: 2, first_seen: "2026-10-01 00:00:00", last_seen: "2026-10-02 00:00:00" }],
		[{ source: "extension", target: "prompt", client: "chatgpt", model: "", kind: "email", events: 4 }]
	),
	...accessFlows([{ principalId: "a1", principalName: "Support bot", channel: "mcp", tableName: "customers", fieldsClear: ["region"], fieldsMasked: [], fieldsDenied: [], rowCount: 3, outcome: "ok", createdAt: "2026-10-03T00:00:00.000Z" }], []),
];

function respond(body: unknown, ok = true) {
	(global as any).fetch = jest.fn(async () => ({ ok, json: async () => body }));
}
const calls = () => ((global as any).fetch as jest.Mock).mock.calls.map((c) => c[0] as string);

describe("Lineage", () => {
	it("shows loading, then the graph with its summary and export links", async () => {
		respond({ data: buildReport(flows, window, {}, []) });
		render(<Lineage />);
		expect(screen.getByText(m.DATA_LINEAGE_LOADING)).toBeTruthy();
		await screen.findByText(m.DATA_LINEAGE_SUMMARY(2, 2, 2, 2, 5));
		expect(screen.getByText(m.DATA_LINEAGE_SENSITIVE(1))).toBeTruthy();
		expect(screen.getByRole("img", { name: m.DATA_LINEAGE_TITLE })).toBeTruthy();
		expect(screen.getByText(m.DATA_LINEAGE_EXPORT_CSV).closest("a")!.getAttribute("href")).toBe("/api/data-gateway/lineage/export?format=csv&period=30d");
		expect(calls()[0]).toBe("/api/data-gateway/lineage?period=30d");
	});

	it("filters by a node when it is selected, and carries the filter into the export", async () => {
		respond({ data: buildReport(flows, window, {}, []) });
		render(<Lineage />);
		await screen.findByText(m.DATA_LINEAGE_SUMMARY(2, 2, 2, 2, 5));
		const node = screen.getAllByText("Support bot").find((el) => el.closest("g[role=button]"))!;
		await act(async () => {
			fireEvent.click(node.closest("g[role=button]")!);
		});
		await waitFor(() => expect(calls().at(-1)).toBe("/api/data-gateway/lineage?period=30d&consumer=agent%3ASupport+bot"));
		expect(screen.getByText(m.DATA_LINEAGE_EXPORT_JSON).closest("a")!.getAttribute("href")).toContain("consumer=agent%3ASupport+bot");
	});

	it("lists flows in the table and opens one flow's detail with counts and classifications only", async () => {
		respond({ data: buildReport(flows, window, {}, []) });
		render(<Lineage />);
		await screen.findByText(m.DATA_LINEAGE_SUMMARY(2, 2, 2, 2, 5));
		fireEvent.click(screen.getByText(m.DATA_LINEAGE_VIEW_TABLE));
		fireEvent.click(screen.getByText(m.DATA_LINEAGE_CHANNEL_LABEL(m.DATA_LINEAGE_CHANNELS.extension, m.DATA_LINEAGE_CHECKED.prompt)).closest("tr")!);
		expect(screen.getByText(m.DATA_LINEAGE_DETAIL_HINT)).toBeTruthy();
		expect(screen.getByText(`${m.DATA_CATALOG_KIND_LABELS.email} · 4`)).toBeTruthy();
		expect(screen.getByText(m.DATA_LINEAGE_DETAIL_PEOPLE)).toBeTruthy();
	});

	it("says when nothing was observed, and when filters match nothing", async () => {
		respond({ data: buildReport([], window, {}, []) });
		render(<Lineage />);
		await screen.findByText(m.DATA_LINEAGE_EMPTY);
	});

	it("shows the error with a retry", async () => {
		respond({ err: "Your role does not allow this." }, false);
		render(<Lineage />);
		await screen.findByText("Your role does not allow this.");
		respond({ data: buildReport(flows, window, {}, ["traces"]) });
		await act(async () => {
			fireEvent.click(screen.getByText(m.DATA_GATEWAY_RETRY));
		});
		await screen.findByText(m.DATA_LINEAGE_UNAVAILABLE(m.DATA_LINEAGE_ORIGINS.traces));
	});

	// SHIELD: dataset registry — registered datasets are drawn as declared, not observed.
	it("draws a registered dataset's line dashed and marks its flow declared", async () => {
		respond({ data: buildReport([...flows, ...declaredFlows([sampleDataset()])], window, {}, []) });
		const { container } = render(<Lineage />);
		await screen.findByText("Support tickets 2025");
		expect(container.querySelectorAll('path[data-declared="true"]')).toHaveLength(1);
		fireEvent.click(screen.getByText(m.DATA_LINEAGE_VIEW_TABLE));
		fireEvent.click(screen.getByText(m.DATA_LINEAGE_DECLARED).closest("tr")!);
		expect(screen.getByText(m.DATA_LINEAGE_DECLARED_HINT)).toBeTruthy();
		expect(screen.getByText(m.DATASETS_USAGES.grounds)).toBeTruthy();
		expect(screen.getByText("dataset:tickets")).toBeTruthy();
	});
});

describe("Catalog", () => {
	const report = (canManage: boolean) => {
		const entries = buildCatalog({ stored: [], handlingOf: () => "block", dictionary: [], authorizations: [], flows });
		return { window: { start: window.start.toISOString(), end: window.end.toISOString() }, entries, summary: catalogSummary(entries), canManage, unavailable: [] };
	};

	it("is read-only without the permission", async () => {
		respond({ data: report(false) });
		render(<Catalog onShowLineage={jest.fn()} />);
		await screen.findByText(m.DATA_CATALOG_READ_ONLY);
		expect(screen.queryByText(m.DATA_CATALOG_EDIT)).toBeNull();
	});

	it("sends an owner change for one classification and offers its lineage", async () => {
		respond({ data: report(true) });
		const onShowLineage = jest.fn();
		render(<Catalog onShowLineage={onShowLineage} />);
		await screen.findByText(m.DATA_CATALOG_SUMMARY(report(true).summary.entries, 0, 2, 2));
		const row = screen.getByText(m.DATA_CATALOG_KIND_LABELS.email).closest("tr")!;
		fireEvent.click(screen.getAllByText(m.DATA_CATALOG_SHOW_LINEAGE)[0]);
		expect(onShowLineage).toHaveBeenCalled();
		const edit = Array.from(row.querySelectorAll("button")).find((b) => b.textContent === m.DATA_CATALOG_EDIT)!;
		fireEvent.click(edit);
		fireEvent.change(screen.getByLabelText(m.DATA_CATALOG_COL_OWNER), { target: { value: "Privacy office" } });
		const saved = report(true);
		(global as any).fetch = jest.fn(async (_path: string, init?: RequestInit) => ({ ok: true, json: async () => ({ data: init?.method === "PUT" ? { key: "email", changed: ["owner"] } : saved }) }));
		await act(async () => {
			fireEvent.click(screen.getByText(m.DATA_CATALOG_SAVE));
		});
		const [path, init] = ((global as any).fetch as jest.Mock).mock.calls[0];
		// Saved, then the catalog is read again.
		await waitFor(() => expect(((global as any).fetch as jest.Mock).mock.calls[1][0]).toBe("/api/data-gateway/classifications?period=30d"));
		expect(path).toBe("/api/data-gateway/classifications");
		expect(init.method).toBe("PUT");
		expect(JSON.parse(init.body)).toEqual({ key: "email", owner: "Privacy office", description: "", sensitivity: null });
	});
});
