/**
 * @jest-environment node
 *
 * SHIELD: dataset registry — the pure rules: what a request may set and how
 * each field is validated, free text scrubbed and locations stripped of
 * credentials; what a dataset lacks to be governed; the approval workflow
 * (nobody approves what they proposed, an incomplete dataset is not
 * approved); filters and the summary.
 */
import {
	coversSource,
	filterDatasets,
	holdsPersonalData,
	missingItems,
	nextActions,
	parseDatasetFilters,
	parseDatasetInput,
	safeLocation,
	stepRefusal,
	summariseDatasets,
	changedFields,
} from "@/lib/platform/datasets/types";
import { redactSecretsForStorage } from "@/lib/platform/retention/content-fields";
import { sampleDataset } from "../../../../../test-support/datasets";

const NOW = new Date("2026-10-15T12:00:00.000Z");
const scrub = (t: string) => redactSecretsForStorage(t);
/** Credential-shaped, made up, and built at run time so it never sits in the source as one. */
const FAKE_KEY = ["sk", "live", "abcdefghijklmnopqrstuvwxyz123456"].join("-");
const parse = (body: unknown) => parseDatasetInput(body, scrub, NOW);

describe("parseDatasetInput", () => {
	it("needs a JSON object with a name", () => {
		for (const body of [null, [], "x", 3]) expect(parse(body)).toEqual({ ok: false, field: "body" });
		expect(parse({})).toEqual({ ok: false, field: "name" });
		expect(parse({ name: "   " })).toEqual({ ok: false, field: "name" });
	});

	it("takes the defaults for what is not given, and ignores the server's fields", () => {
		const r = parse({ name: "Tickets", status: "approved", approvedByUserId: "me", databaseConfigId: "cfg_other" });
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.value).toMatchObject({ name: "Tickets", purpose: "training", sourceType: "internal", ownerUserId: null, systemKeys: [] });
		expect(Object.keys(r.value)).not.toEqual(expect.arrayContaining(["status", "approvedByUserId", "databaseConfigId"]));
	});

	it.each([
		["purpose", "pretraining"],
		["sourceType", "scraped"],
		["legalBasis", "because"],
		["ownerUserId", "not an id!"],
		["checksum", "abc"],
		["collectedFrom", "2026-13-01"],
		["qualityExaminedAt", "2099-01-01"],
		["dataClasses", ["pii", "medical"]],
		["sensitiveKinds", ["Email!"]],
		["systemKeys", ["no-colon"]],
		["dictionaryTables", ["drop table;"]],
		["lineageSources", ["nonsense"]],
		["quality", "fine"],
		["specialCategories", "yes"],
	])("refuses a malformed %s", (field, value) => {
		expect(parse({ name: "Tickets", [field]: value })).toEqual({ ok: false, field });
	});

	it("refuses a collection that ends before it starts", () => {
		expect(parse({ name: "T", collectedFrom: "2025-06-01", collectedTo: "2025-01-01" })).toEqual({ ok: false, field: "collectedTo" });
	});

	it("scrubs credential-shaped strings from free text and strips credentials and query strings from locations", () => {
		const r = parse({
			name: "Tickets",
			legalNotes: `see vault, ${FAKE_KEY}`,
			origin: "https://user:hunter22@export.example.com/tickets?sig=SECRETSIG#frag",
			location: "https://bob:pw@store.example.com/data/v1?X-Amz-Signature=abc123",
		});
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.value.legalNotes).not.toContain(FAKE_KEY);
		expect(r.value.origin).toBe("https://export.example.com/tickets");
		expect(r.value.location).toBe("https://store.example.com/data/v1");
	});

	it("normalizes the checksum and lineage sources", () => {
		const r = parse({ name: "T", checksum: `sha256:${"A".repeat(64)}`, lineageSources: ["dataset:tickets", "dataset:tickets"] });
		expect(r.ok && r.value.checksum).toBe("a".repeat(64));
		expect(r.ok && r.value.lineageSources).toEqual(["dataset:tickets"]);
	});

	it("keeps a field not given on an update, and reports which changed", () => {
		const base = parse({ name: "T", license: "CC-BY-4.0", dataClasses: ["public"] });
		if (!base.ok) throw new Error("base");
		const next = parseDatasetInput({ license: "MIT" }, scrub, NOW, base.value);
		if (!next.ok) throw new Error("next");
		expect(next.value.dataClasses).toEqual(["public"]);
		expect(changedFields(base.value, next.value)).toEqual(["license"]);
	});
});

describe("safeLocation", () => {
	it("keeps paths and bucket names, and drops queries", () => {
		expect(safeLocation("s3://bucket/path/file.parquet")).toBe("s3://bucket/path/file.parquet");
		expect(safeLocation("/mnt/data/set?token=x")).toBe("/mnt/data/set");
		expect(safeLocation("warehouse.schema.table")).toBe("warehouse.schema.table");
	});
});

describe("missingItems", () => {
	it("is empty for a governed dataset", () => {
		expect(sampleDataset().missing).toEqual([]);
	});

	it("names each gap: owner (or one who left), provenance, license, legal basis, classes, examination, systems", () => {
		const d = sampleDataset({ ownerUserId: null, origin: "", license: " ", legalBasis: null, dataClasses: [], quality: { relevance: "ok" }, systems: [] });
		expect(missingItems(d, true)).toEqual(["owner", "provenance", "license", "legal_basis", "classification", "quality", "systems"]);
		expect(missingItems(sampleDataset(), false)).toEqual(["owner"]);
	});

	it("does not accept 'not applicable' as the legal basis of personal data", () => {
		expect(missingItems(sampleDataset({ legalBasis: "not_applicable" }), true)).toEqual(["legal_basis"]);
		expect(missingItems(sampleDataset({ legalBasis: "not_applicable", dataClasses: ["public"], sensitiveKinds: [] }), true)).toEqual([]);
		expect(holdsPersonalData(["customer"], ["phone"])).toBe(true);
	});
});

describe("the workflow", () => {
	const proposed = { status: "proposed" as const, proposedByUserId: "user_a", missing: [] };

	it("lets a second person approve a complete proposal, never the proposer", () => {
		expect(stepRefusal("approve", proposed, "user_b")).toBeNull();
		expect(stepRefusal("approve", proposed, "user_a")).toEqual({ reason: "self_approval" });
		expect(stepRefusal("approve", proposed, null)).toEqual({ reason: "self_approval" });
		expect(stepRefusal("approve", { ...proposed, missing: ["license"] }, "user_b")).toEqual({ reason: "incomplete", missing: ["license"] });
	});

	it("opens only the steps the status allows", () => {
		expect(stepRefusal("reopen", proposed, "user_b")).toEqual({ reason: "status" });
		expect(stepRefusal("approve", { ...proposed, status: "approved" }, "user_b")).toEqual({ reason: "status" });
		expect(nextActions(proposed, "user_b", true)).toEqual(["approve", "retire"]);
		expect(nextActions(proposed, "user_a", true)).toEqual(["retire"]);
		expect(nextActions({ ...proposed, status: "retired" }, "user_a", true)).toEqual(["reopen"]);
		expect(nextActions(proposed, "user_b", false)).toEqual([]);
	});
});

describe("filters and summary", () => {
	const rows = [
		sampleDataset(),
		sampleDataset({ id: "ds_2", name: "Eval set", purpose: "evaluation", status: "proposed", ownerUserId: null, systems: [{ key: "otel:other", name: "Other" }] }),
		sampleDataset({ id: "ds_3", name: "Old", status: "retired" }),
	];

	it("reads only well-formed filters", () => {
		expect(parseDatasetFilters(new URLSearchParams("status=bogus&purpose=evaluation&system=otel:support&owner=unassigned&incomplete=1&q=Eval"))).toEqual({
			purpose: "evaluation",
			system: "otel:support",
			owner: "unassigned",
			incomplete: true,
			q: "eval",
		});
	});

	it("filters by status, purpose, system, owner, completeness and name", () => {
		expect(filterDatasets(rows, { status: "proposed" }).map((d) => d.id)).toEqual(["ds_2"]);
		expect(filterDatasets(rows, { system: "otel:support" }).map((d) => d.id)).toEqual(["ds_1", "ds_3"]);
		expect(filterDatasets(rows, { owner: "unassigned" }).map((d) => d.id)).toEqual(["ds_2"]);
		expect(filterDatasets(rows, { incomplete: true }).map((d) => d.id)).toEqual(["ds_2"]);
		expect(filterDatasets(rows, { q: "old" }).map((d) => d.id)).toEqual(["ds_3"]);
	});

	it("summarizes, counting gaps and systems only for datasets not retired", () => {
		expect(summariseDatasets(rows)).toEqual({ total: 3, proposed: 1, approved: 1, retired: 1, incomplete: 1, linkedSystems: 2, personalData: 2 });
	});

	it("knows which lineage sources a dataset corresponds to", () => {
		expect(coversSource(sampleDataset(), "dataset:tickets")).toBe(true);
		expect(coversSource(sampleDataset({ lineageSources: ["connected_system:wiki"] }), "connected_system:wiki")).toBe(true);
		expect(coversSource(sampleDataset(), "dataset:orders")).toBe(false);
	});
});
