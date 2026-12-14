/**
 * @jest-environment node
 *
 * SHIELD: NAIC Exhibit D — the 25 data element types in the Supplement's own
 * wording and order; tag and data dictionary validation; CSV import of a data
 * dictionary; the per-system data profile and its flags; the Exhibit D grid
 * for a line of business; and the dataset-level NAIC and privacy fields.
 */
import getMessage from "@/constants/messages";
import {
	NAIC_ELEMENTS,
	buildDataProfiles,
	buildExhibitD,
	dictionaryFromCsv,
	elementFromCell,
	elementLabel,
	elementRef,
	lineParam,
	mergeFields,
	parseElementsInput,
	parseFieldsInput,
	type DataElementTag,
} from "@/lib/platform/datasets/naic";
import { parseDatasetInput, GOVERNED_FIELDS, FREE_TEXT_FIELDS } from "@/lib/platform/datasets/types";
import { sampleDataset } from "../../../../../test-support/datasets";

const scrub = (s: string) => s.replace(/SECRET-\w+/g, "[redacted]");
const NOW = new Date("2026-10-28T12:00:00.000Z");

// Exhibit D, column (1), as printed in the AI Systems Evaluation Supplement v6.0 (exposed 2026-10-16).
const SUPPLEMENT = [
	"Aerial Imagery",
	"Age, Gender, Ethnicity/Race",
	"Consumer or Other Type of Insurance/Risk Score",
	"Crime Statistics",
	"Criminal Convictions (Exclude Auto-Related Convictions)",
	"Driving Behavior",
	"Education Level (Including school aptitude scores, etc.)",
	"Facial or Body Detection / Recognition / Analysis",
	"Geocoding (including address, city, county, state, ZIP code, lat/long, MSA/CSA, etc.)",
	"Geo-Demographics (including ZIP/county-based demographic characteristics)",
	"Household Composition",
	"Image/video Analysis",
	"Income",
	"Job History",
	"Loss Experience",
	"Medical, including Biometrics, genetic information, pre-existing conditions, diagnostic data, etc.",
	"Natural Catastrophe Hazard (Fire, Wind, Hail, Earthquake, Severe Convective Storms)",
	"Online social media, including characteristics for targeted advertising",
	"Personal Financial Information",
	"Reasonable Accommodations or Policy Modifications (granted or requested)",
	"Telematics/Usage-based insurance",
	"Vehicle-Specific Data including VIN characteristics",
	"Voice Analysis",
	"Weather",
	"Other: Non-Traditional Data Elements",
];

function tag(patch: Partial<DataElementTag> = {}): DataElementTag {
	return {
		id: "t1",
		datasetId: "ds_1",
		element: "insurance_risk_score",
		otherLabel: "",
		assetKey: "",
		uses: ["operational"],
		usage: "Rating factor",
		outputUse: "Sets the tier",
		internalSource: "",
		vendorName: "Credit bureau",
		vendorKey: null,
		linesOfBusiness: ["Personal Auto"],
		...patch,
	};
}

describe("the 25 data element types", () => {
	it("are the Supplement's, in its order and wording", () => {
		expect(NAIC_ELEMENTS).toHaveLength(25);
		expect(NAIC_ELEMENTS.map((e) => elementLabel(e))).toEqual(SUPPLEMENT);
		expect(NAIC_ELEMENTS.map(elementRef)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
	});

	it("label an Other element with its own name", () => {
		expect(elementLabel("other", "Pet ownership")).toBe("Other: Non-Traditional Data Elements: Pet ownership");
	});

	it("are read from a CSV cell by key, Ref or wording", () => {
		expect(elementFromCell("medical")).toBe("medical");
		expect(elementFromCell("21")).toBe("telematics_ubi");
		expect(elementFromCell("weather")).toBe("weather");
		expect(elementFromCell("crime statistics")).toBe("crime_statistics");
		expect(elementFromCell("")).toBeNull();
		expect(elementFromCell("26")).toBeUndefined();
		expect(elementFromCell("horoscope")).toBeUndefined();
	});
});

describe("element tags", () => {
	const systems = ["model:pricing-glm-v3", "application:claims-triage"];
	const ok = (elements: unknown[]) => parseElementsInput({ elements }, scrub, systems);
	const base = { element: "telematics_ubi", uses: ["training", "operational"], internalSource: "Policy admin" };

	it("accept a well-formed list, keep uses in order and scrub free text", () => {
		const r = ok([{ ...base, usage: "Uses SECRET-abc to score", linesOfBusiness: "Personal Auto, personal auto; Commercial Auto", assetKey: "model:pricing-glm-v3" }]);
		expect(r).toMatchObject({ ok: true, value: [{ element: "telematics_ubi", uses: ["operational", "training"], usage: "Uses [redacted] to score", linesOfBusiness: ["Personal Auto", "Commercial Auto"], vendorKey: null }] });
	});

	it("refuse a bad body, an unknown element, a missing use or a missing source", () => {
		expect(parseElementsInput([], scrub, systems)).toMatchObject({ ok: false, field: "body" });
		expect(parseElementsInput({ elements: "x" }, scrub, systems)).toMatchObject({ ok: false, field: "elements" });
		expect(ok([{ ...base, element: "horoscope" }])).toMatchObject({ ok: false, field: "element", index: 0 });
		expect(ok([base, { ...base, uses: [] }])).toMatchObject({ ok: false, field: "uses", index: 1 });
		expect(ok([{ ...base, uses: ["marketing"] }])).toMatchObject({ ok: false, field: "uses" });
		expect(ok([{ ...base, internalSource: "" }])).toMatchObject({ ok: false, field: "source" });
	});

	it("take a name for Other only", () => {
		expect(ok([{ ...base, element: "other" }])).toMatchObject({ ok: false, field: "otherLabel" });
		expect(ok([{ ...base, otherLabel: "Pets" }])).toMatchObject({ ok: false, field: "otherLabel" });
		expect(ok([{ ...base, element: "other", otherLabel: "Pets" }])).toMatchObject({ ok: true });
	});

	it("name only an AI system the dataset feeds, and only a vendor key", () => {
		expect(ok([{ ...base, assetKey: "model:someone-else" }])).toMatchObject({ ok: false, field: "assetKey" });
		expect(ok([{ ...base, vendorKey: "model:gpt-4o" }])).toMatchObject({ ok: false, field: "vendorKey" });
		expect(ok([{ element: "income", uses: ["testing"], vendorKey: "vendor:acme" }])).toMatchObject({ ok: true, value: [{ vendorKey: "vendor:acme", vendorName: "" }] });
	});

	it("refuse the same element twice for the same system", () => {
		expect(ok([base, { ...base }])).toMatchObject({ ok: false, field: "duplicate", index: 1 });
		expect(ok([base, { ...base, assetKey: "model:pricing-glm-v3" }])).toMatchObject({ ok: true });
	});

	it("refuse too many lines of business", () => {
		expect(ok([{ ...base, linesOfBusiness: Array.from({ length: 21 }, (_, i) => `Line ${i}`) }])).toMatchObject({ ok: false, field: "linesOfBusiness" });
	});
});

describe("data dictionary", () => {
	it("validates fields and refuses duplicate names ignoring case", () => {
		expect(parseFieldsInput({ fields: [{ name: "dob", element: "age_gender_ethnicity_race", sensitive: true }] }, scrub)).toMatchObject({ ok: true, value: [{ name: "dob", element: "age_gender_ethnicity_race", sensitive: true, description: "" }] });
		expect(parseFieldsInput({ fields: [{ name: "a" }, { name: "A" }] }, scrub)).toMatchObject({ ok: false, field: "duplicate", index: 1 });
		expect(parseFieldsInput({ fields: [{ name: "" }] }, scrub)).toMatchObject({ ok: false, field: "name" });
		expect(parseFieldsInput({ fields: [{ name: "x", element: "nope" }] }, scrub)).toMatchObject({ ok: false, field: "element" });
		expect(parseFieldsInput({ fields: [{ name: "x", sensitive: "yes" }] }, scrub)).toMatchObject({ ok: false, field: "sensitive" });
		expect(parseFieldsInput({ fields: "x" }, scrub)).toMatchObject({ ok: false, field: "fields" });
	});

	it("imports a CSV by header name, in any order, reading Ref, wording and yes/no", () => {
		const csv = '﻿Sensitive,Field Name,NAIC Element,Data Type,Description\r\nyes,dob,2,date,"Date of birth, as given"\nno,zip,"Geocoding (including address, city, county, state, ZIP code, lat/long, MSA/CSA, etc.)",string,\n,formula,,string,"\'=SUM(A1)"\n';
		const r = dictionaryFromCsv(csv);
		expect(r).toMatchObject({ ok: true });
		const rows = (r as { value: Record<string, unknown>[] }).value;
		expect(rows[0]).toEqual({ sensitive: true, name: "dob", element: "age_gender_ethnicity_race", dataType: "date", description: "Date of birth, as given" });
		expect(rows[1]).toMatchObject({ name: "zip", element: "geocoding", sensitive: false });
		expect(rows[2]).toMatchObject({ name: "formula", element: null, description: "=SUM(A1)" });
		expect(parseFieldsInput({ fields: rows }, scrub)).toMatchObject({ ok: true });
	});

	it("refuses a CSV without a name column, an unknown element or a bad sensitive value, with the row", () => {
		expect(dictionaryFromCsv("")).toMatchObject({ ok: false, reason: "empty" });
		expect(dictionaryFromCsv("description\nx")).toMatchObject({ ok: false, reason: "header" });
		expect(dictionaryFromCsv("name,element\na,1\nb,horoscope")).toMatchObject({ ok: false, reason: "element", row: 3 });
		expect(dictionaryFromCsv("name,sensitive\na,maybe")).toMatchObject({ ok: false, reason: "sensitive", row: 2 });
		expect(dictionaryFromCsv("x".repeat(500_001))).toMatchObject({ ok: false, reason: "too_large" });
	});

	it("merges by name: same name replaced in place, new names appended", () => {
		const f = (name: string, description = "") => ({ name, description, dataType: "", source: "", element: null, sensitive: false });
		expect(mergeFields([f("a", "old"), f("b")], [f("A", "new"), f("c")]).map((x) => `${x.name}:${x.description}`)).toEqual(["A:new", "b:", "c:"]);
	});
});

describe("dataset NAIC and privacy fields", () => {
	it("parse, validate and propose an approved dataset again when they change", () => {
		const r = parseDatasetInput({ name: "x", externalConsumerData: true, sensitiveAttributes: ["medical", "age"], privacyNotice: "GLBA notice v3 SECRET-k", npiPresent: true }, scrub, NOW);
		expect(r).toMatchObject({ ok: true, value: { externalConsumerData: true, sensitiveAttributes: ["age", "medical"], privacyNotice: "GLBA notice v3 [redacted]", npiPresent: true } });
		expect(parseDatasetInput({ name: "x", sensitiveAttributes: ["shoe_size"] }, scrub, NOW)).toMatchObject({ ok: false, field: "sensitiveAttributes" });
		expect(parseDatasetInput({ name: "x", npiPresent: "yes" }, scrub, NOW)).toMatchObject({ ok: false, field: "npiPresent" });
		expect(parseDatasetInput({ name: "x", externalConsumerData: 1 }, scrub, NOW)).toMatchObject({ ok: false, field: "externalConsumerData" });
		expect(parseDatasetInput({ name: "x", npiPresent: null }, scrub, NOW)).toMatchObject({ ok: true, value: { npiPresent: null } });
		expect(GOVERNED_FIELDS).toEqual(expect.arrayContaining(["externalConsumerData", "sensitiveAttributes", "privacyNotice", "npiPresent"]));
		expect(FREE_TEXT_FIELDS).toContain("privacyNotice");
	});
});

describe("data profiles", () => {
	const pricing = sampleDataset({ id: "ds_1", name: "Rating data", systems: [{ key: "model:pricing", name: "Pricing GLM" }, { key: "app:quote", name: "Quote app" }] });

	it("apply a dataset-wide tag to every system it feeds and a system tag to that system only", () => {
		const profiles = buildDataProfiles({
			datasets: [pricing],
			tags: [tag(), tag({ id: "t2", element: "weather", assetKey: "model:pricing", vendorName: "", internalSource: "Weather feed", uses: ["training"] })],
		});
		expect(profiles.get("model:pricing")!.elements.map((e) => e.element)).toEqual(["insurance_risk_score", "weather"]);
		expect(profiles.get("app:quote")!.elements.map((e) => e.element)).toEqual(["insurance_risk_score"]);
		expect(profiles.get("model:pricing")!.sources).toEqual({ internal: ["Weather feed"], thirdParty: [{ name: "Credit bureau", vendorKey: null }] });
		expect(profiles.get("model:pricing")!.elements[0]).toMatchObject({ ref: 3, label: SUPPLEMENT[2], datasetId: "ds_1" });
	});

	it("flag external consumer data, protected class, medical, NPI and third-party training data", () => {
		const flagged = buildDataProfiles({
			datasets: [{ ...pricing, npiPresent: true, sensitiveAttributes: ["genetic"] }],
			tags: [tag({ uses: ["training"] }), tag({ id: "t2", element: "age_gender_ethnicity_race", vendorName: "", internalSource: "Applications", vendorKey: null })],
		}).get("model:pricing")!;
		expect(flagged.flags).toMatchObject({ externalConsumerData: true, protectedClass: true, medical: true, npi: true, thirdPartyTrainingData: true, sensitiveAttributes: ["genetic"], personalData: true });

		const plain = buildDataProfiles({ datasets: [pricing], tags: [tag({ element: "weather", vendorName: "NOAA" })] }).get("model:pricing")!;
		expect(plain.flags).toMatchObject({ externalConsumerData: false, protectedClass: false, medical: false, npi: false, thirdPartyTrainingData: false });

		const declared = buildDataProfiles({ datasets: [{ ...pricing, externalConsumerData: true, sensitiveAttributes: ["age"] }], tags: [] }).get("app:quote")!;
		expect(declared.flags).toMatchObject({ externalConsumerData: true, protectedClass: true, medical: false });

		const fromDictionary = buildDataProfiles({ datasets: [pricing], tags: [], fieldElements: new Map([["ds_1", ["medical" as const]]]) }).get("model:pricing")!;
		expect(fromDictionary.flags.medical).toBe(true);
	});

	it("leave out retired datasets and tags of datasets not listed", () => {
		const profiles = buildDataProfiles({ datasets: [{ ...pricing, status: "retired" }], tags: [tag(), tag({ id: "t9", datasetId: "ds_other" })] });
		expect(profiles.size).toBe(0);
	});

	it("collect vendor keys and lines of business", () => {
		const p = buildDataProfiles({ datasets: [pricing], tags: [tag({ vendorKey: "vendor:acme", linesOfBusiness: ["Personal Auto", "Homeowners"] })] }).get("app:quote")!;
		expect(p.vendorKeys).toEqual(["vendor:acme"]);
		expect(p.linesOfBusiness).toEqual(["Personal Auto", "Homeowners"]);
	});
});

describe("Exhibit D", () => {
	const auto = sampleDataset({ id: "ds_1", name: "Auto rating", systems: [{ key: "model:pricing", name: "Pricing GLM" }] });
	const home = sampleDataset({ id: "ds_2", name: "Home claims", systems: [{ key: "app:claims", name: "Claims triage" }] });
	const tags = [
		tag(),
		tag({ id: "t2", datasetId: "ds_2", element: "aerial_imagery", vendorName: "SkyCo", linesOfBusiness: ["Homeowners"], uses: ["operational"], usage: "Roof condition", outputUse: "" }),
		tag({ id: "t3", datasetId: "ds_2", element: "weather", vendorName: "", internalSource: "Cat model", linesOfBusiness: [] }),
		tag({ id: "t4", datasetId: "ds_1", element: "other", otherLabel: "Pet ownership", vendorName: "", internalSource: "Applications" }),
	];

	it("fills the 25 rows in order for a line of business, with the systems relying on the data", () => {
		const grid = buildExhibitD({ datasets: [auto, home], tags }, "personal auto", NOW);
		expect(grid.rows).toHaveLength(25);
		expect(grid.rows.map((r) => r.ref)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
		const used = grid.rows.filter((r) => r.used).map((r) => r.element);
		// Weather names no line, so it answers for every line; aerial imagery is Homeowners only.
		expect(used).toEqual(["insurance_risk_score", "weather", "other"]);
		expect(grid.systems).toEqual([
			{ key: "app:claims", name: "Claims triage" },
			{ key: "model:pricing", name: "Pricing GLM" },
		]);
		const score = grid.rows[2];
		expect(score).toMatchObject({ vendors: [{ name: "Credit bureau", vendorKey: null }], internalSources: [], datasets: [{ id: "ds_1", name: "Auto rating" }] });
		expect(score.howUsed).toBe(`${getMessage().NAIC_DATA_USE_LABELS.operational}. Rating factor. ${getMessage().NAIC_EXHIBIT_D_OUTPUT_USE("Sets the tier")}`);
		expect(grid.rows[24]).toMatchObject({ otherLabels: ["Pet ownership"], internalSources: ["Applications"] });
		expect(grid.rows[0]).toMatchObject({ used: false, howUsed: "", vendors: [] });
		expect(grid.linesOfBusiness).toEqual(["Homeowners", "Personal Auto"]);
		expect(grid.lineOfBusiness).toBe("personal auto");
	});

	it("answers for every line without one, and leaves retired datasets out", () => {
		const all = buildExhibitD({ datasets: [auto, home], tags }, null, NOW);
		expect(all.rows.filter((r) => r.used)).toHaveLength(4);
		const retired = buildExhibitD({ datasets: [auto, { ...home, status: "retired" }], tags }, null, NOW);
		expect(retired.rows[0].used).toBe(false);
		expect(retired.systems.map((s) => s.key)).toEqual(["model:pricing"]);
	});

	it("reads the line parameter", () => {
		expect(lineParam(new URLSearchParams(""))).toBeNull();
		expect(lineParam(new URLSearchParams("line=%20"))).toBeNull();
		expect(lineParam(new URLSearchParams("line=Personal%20Auto"))).toBe("Personal Auto");
		expect(lineParam(new URLSearchParams(`line=${"x".repeat(81)}`))).toBeUndefined();
	});
});
