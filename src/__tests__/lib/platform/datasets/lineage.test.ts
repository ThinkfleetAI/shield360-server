/**
 * @jest-environment node
 *
 * SHIELD: dataset registry and data lineage — registered datasets become
 * declared flows (dataset → AI system, no events, drawn dashed), never mixed
 * up with what was observed; discovery suggests observed sources that look
 * like datasets and are not registered yet.
 */
import { declaredFlows, suggestDatasets } from "@/lib/platform/datasets/lineage";
import { accessFlows, buildGraph, buildReport, toolCallFlows, traceFlows } from "@/lib/platform/data-lineage/derive";
import { parseLineageFilters } from "@/lib/platform/data-lineage/types";
import { sampleDataset } from "../../../../../test-support/datasets";

const window = { start: new Date("2026-09-15T00:00:00.000Z"), end: new Date("2026-10-15T00:00:00.000Z") };

describe("declaredFlows", () => {
	it("draws one declared flow per dataset and system, with the dataset's classes, and none for a retired dataset", () => {
		const flows = declaredFlows([
			sampleDataset({ systems: [{ key: "otel:a", name: "Bot A" }, { key: "otel:b", name: "Bot B" }] }),
			sampleDataset({ id: "ds_r", name: "Old", status: "retired" }),
			sampleDataset({ id: "ds_n", name: "Unlinked", systems: [] }),
		]);
		expect(flows).toHaveLength(2);
		expect(flows[0]).toMatchObject({
			origin: "registry",
			declared: true,
			usage: "grounds",
			source: { type: "registered_dataset", name: "Support tickets 2025" },
			consumer: { type: "ai_system", name: "Bot A" },
			destination: null,
			events: 0,
			classes: ["customer", "pii"],
			kinds: { email: 0 },
			corresponds: ["dataset:tickets"],
		});
	});

	it("marks a line declared only when no observed flow is behind it", () => {
		const declared = declaredFlows([sampleDataset()]);
		const { links } = buildGraph(declared);
		expect(links).toEqual([expect.objectContaining({ from: "source/registered_dataset:Support tickets 2025", to: "consumer/ai_system:Support bot", declared: true, sensitive: true, events: 0 })]);
		const observed = accessFlows([{ principalId: "a1", principalName: "Support bot", channel: "mcp", tableName: "tickets", fieldsClear: [], fieldsMasked: [], fieldsDenied: [], rowCount: 1, outcome: "ok", createdAt: "2026-10-01T00:00:00.000Z" }], []);
		const report = buildReport([...observed, ...declared], window, {}, []);
		expect(report.links.filter((l) => l.declared)).toHaveLength(1);
		expect(report.links.filter((l) => !l.declared).length).toBeGreaterThan(0);
		expect(report.summary.byOrigin.registry).toBe(1);
	});

	it("can be filtered by origin, source and classification like any flow", () => {
		const flows = declaredFlows([sampleDataset()]);
		const filters = parseLineageFilters(new URLSearchParams("origin=registry&source=registered_dataset:Support tickets 2025&classification=email"));
		expect(buildReport(flows, window, filters, []).flows).toHaveLength(1);
		expect(buildReport(flows, window, { origin: "guard" }, []).flows).toHaveLength(0);
	});
});

describe("suggestDatasets", () => {
	const observed = [
		...accessFlows(
			[
				{ principalId: "a1", principalName: "Support bot", channel: "mcp", tableName: "tickets", fieldsClear: [], fieldsMasked: [], fieldsDenied: [], rowCount: 1, outcome: "ok", createdAt: "2026-10-01T00:00:00.000Z" },
				{ principalId: "a2", principalName: "Sales bot", channel: "mcp", tableName: "orders", fieldsClear: [], fieldsMasked: [], fieldsDenied: [], rowCount: 1, outcome: "ok", createdAt: "2026-10-02T00:00:00.000Z" },
			],
			[]
		),
		...toolCallFlows([{ agent_id: "a1", agent_name: "Support bot", tool: "search", resource_kind: "documents", resource_id: "", events: 7, ok: 7, redacted: 0, denied: 0, errors: 0, first_seen: "2026-10-01 00:00:00", last_seen: "2026-10-03 00:00:00" }], new Map()),
		...traceFlows([
			{ app: "rag-api", kind: "database", target: "pinecone", provider: "", events: 40, errors: 0, first_seen: "2026-10-01 00:00:00", last_seen: "2026-10-04 00:00:00" },
			{ app: "billing", kind: "database", target: "postgresql", provider: "", events: 90, errors: 0, first_seen: "2026-10-01 00:00:00", last_seen: "2026-10-04 00:00:00" },
		]),
	];

	it("suggests dictionary tables agents read, connected systems and vector stores not yet registered, busiest first", () => {
		const out = suggestDatasets([...observed, ...declaredFlows([sampleDataset()])], [sampleDataset()]);
		expect(out.map((s) => [s.sourceId, s.reason])).toEqual([
			["database:pinecone", "vector_store"],
			["connected_system:documents", "connected_system"],
			["dataset:orders", "dictionary_table"],
		]);
		expect(out[0]).toMatchObject({ purpose: "rag", consumers: ["rag-api"], events: 40 });
	});

	it("drops a source once a registered dataset names it as a lineage source", () => {
		const out = suggestDatasets(observed, [sampleDataset({ dictionaryTables: [], lineageSources: ["database:pinecone", "dataset:tickets"] })]);
		expect(out.map((s) => s.sourceId)).toEqual(["connected_system:documents", "dataset:orders"]);
	});
});
