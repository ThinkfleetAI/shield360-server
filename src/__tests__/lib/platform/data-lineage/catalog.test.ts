/**
 * @jest-environment node
 *
 * SHIELD: data classification catalog — one entry per data class and per
 * kind of sensitive data (and any other kind seen), with the owner and
 * sensitivity the organisation set or the default, handling from the
 * enforcement policy, data gateway coverage and where it was seen; updates
 * are validated; saves are scoped to the organisation and report what
 * changed; lineage evidence names classifications, never nodes.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		dataClassification: { findMany: jest.fn(async () => []), findUnique: jest.fn(async () => null), upsert: jest.fn(async () => ({})) },
	},
}));
jest.mock("@/lib/platform/collector/enforcement-store", () => ({
	organisationIdOfConfig: jest.fn(async () => "org_a"),
	effectiveEnforcementPolicy: jest.fn(async () => ({ settings: {} })),
}));
jest.mock("@/lib/platform/data-gateway/store", () => ({ listDictionary: jest.fn(async () => []), listAuthorizations: jest.fn(async () => []) }));
jest.mock("@/lib/platform/data-lineage/sources", () => ({ readLineageFlows: jest.fn(async () => ({ flows: [], unavailable: [] })) }));

import prisma from "@/lib/prisma";
import { buildCatalog, catalogSummary, defaultSensitivity, gatewayDefault, parseClassificationUpdate } from "@/lib/platform/data-lineage/catalog-model";
import { lineageEvidence, saveClassification } from "@/lib/platform/data-lineage/catalog";
import { accessFlows, guardFlows } from "@/lib/platform/data-lineage/derive";
import { readLineageFlows } from "@/lib/platform/data-lineage/sources";
import { AI_GUARD_KINDS } from "@/lib/platform/collector/ai-guard";
import { DATA_CLASSES, type Authorization, type DictionaryTable } from "@/lib/platform/data-gateway/types";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

const dictionary: DictionaryTable[] = [
	{
		id: "t1",
		tableName: "customers",
		description: "",
		owner: "",
		updatedAt: null,
		columns: [
			{ name: "email", type: "String", dataClass: "pii", suggestedClass: "pii", confirmed: true, description: "" },
			{ name: "phone", type: "String", dataClass: "pii", suggestedClass: "pii", confirmed: true, description: "" },
		],
	},
];
const auth = (patch: Partial<Authorization>): Authorization => ({
	id: "a",
	name: "a",
	principalType: "agent",
	agentId: "x",
	purposes: [],
	tables: [],
	clearClasses: [],
	maskedClasses: [],
	deniedFields: [],
	rowFilter: null,
	maxRows: 10,
	aggregateOnly: false,
	enabled: true,
	updatedAt: null,
	...patch,
});

const flows = [
	...guardFlows(
		[{ source: "extension", target: "prompt", client: "chatgpt", model: "", events: 8, allowed: 0, warned: 0, redacted: 5, blocked: 3, people: 2, first_seen: "2026-10-01 00:00:00", last_seen: "2026-10-03 00:00:00" }],
		[
			{ source: "extension", target: "prompt", client: "chatgpt", model: "", kind: "email", events: 8 },
			{ source: "extension", target: "prompt", client: "chatgpt", model: "", kind: "employee_id", events: 1 },
		]
	),
	...accessFlows([{ principalId: "a1", principalName: "Bot", channel: "mcp", tableName: "customers", fieldsClear: [], fieldsMasked: ["email"], fieldsDenied: [], rowCount: 2, outcome: "ok", createdAt: "2026-10-04T00:00:00.000Z" }], dictionary),
];

describe("buildCatalog", () => {
	const entries = buildCatalog({
		stored: [{ key: "pii", owner: "Privacy office", sensitivity: null, description: "Personal data", updatedAt: "2026-10-01T00:00:00.000Z" }, { key: "email", owner: "", sensitivity: "confidential", description: "", updatedAt: null }],
		handlingOf: (channel, kind) => (kind === "email" ? (channel === "browser" ? "mask" : "warn") : "off"),
		dictionary,
		authorizations: [auth({ clearClasses: ["public", "internal"], maskedClasses: ["pii"] }), auth({ clearClasses: ["pii"], enabled: false })],
		flows,
	});
	const byKey = new Map(entries.map((e) => [e.key, e]));

	it("lists every class, every guard kind and kinds only seen, classes first", () => {
		expect(entries.slice(0, DATA_CLASSES.length).map((e) => e.key)).toEqual([...DATA_CLASSES]);
		for (const kind of AI_GUARD_KINDS) expect(byKey.get(kind)?.family).toBe("kind");
		expect(byKey.get("employee_id")).toMatchObject({ family: "kind", parentClass: null, sensitivity: "confidential" });
	});

	it("carries what the organization set, or the default sensitivity", () => {
		expect(byKey.get("pii")).toMatchObject({ owner: "Privacy office", sensitivity: "restricted", sensitivityIsDefault: true, description: "Personal data", updatedAt: "2026-10-01T00:00:00.000Z" });
		expect(byKey.get("email")).toMatchObject({ parentClass: "pii", sensitivity: "confidential", sensitivityIsDefault: false });
		expect(byKey.get("public")).toMatchObject({ sensitivity: "public", owner: "" });
	});

	it("shows each kind's handling per channel and each class's gateway default and coverage", () => {
		expect(byKey.get("email")!.handling).toEqual({ browser: "mask", proxy: "warn", coding_agents: "warn" });
		expect(byKey.get("pii")!.handling).toBeNull();
		// The disabled authorization does not count.
		expect(byKey.get("pii")!.gateway).toEqual({ default: "denied", clear: 0, masked: 1, columns: 2 });
		expect(byKey.get("secret")!.gateway!.default).toBe("never_released");
		expect(gatewayDefault("internal")).toBe("released");
	});

	it("says where each classification was seen", () => {
		expect(byKey.get("email")!.seen).toMatchObject({ flows: 1, events: 8, consumers: 1, destinations: 1, blocked: 3, masked: 5 });
		expect(byKey.get("pii")!.seen).toMatchObject({ flows: 2, consumers: 2 });
		expect(byKey.get("iban")!.seen).toBeNull();
		expect(catalogSummary(entries)).toMatchObject({ owned: 1, seen: 3, seenUnowned: 2 });
	});

	it("defaults kinds to their class's sensitivity", () => {
		expect([defaultSensitivity("api_key"), defaultSensitivity("email"), defaultSensitivity("customer"), defaultSensitivity("other_kind")]).toEqual(["restricted", "restricted", "confidential", "confidential"]);
	});
});

describe("parseClassificationUpdate", () => {
	it("accepts a class or a well-formed kind, bounded text and a known sensitivity or null", () => {
		expect(parseClassificationUpdate({ key: "pii", owner: "  DPO  ", sensitivity: "restricted" })).toEqual({ ok: true, value: { key: "pii", owner: "DPO", sensitivity: "restricted" } });
		expect(parseClassificationUpdate({ key: "employee_id", sensitivity: null, description: "x".repeat(600) })).toEqual({ ok: true, value: { key: "employee_id", sensitivity: null, description: "x".repeat(500) } });
	});

	it("refuses anything else, naming the field", () => {
		expect(parseClassificationUpdate(null)).toEqual({ ok: false, field: "body" });
		expect(parseClassificationUpdate([])).toEqual({ ok: false, field: "body" });
		expect(parseClassificationUpdate({ key: "Robert'); DROP" })).toEqual({ ok: false, field: "key" });
		expect(parseClassificationUpdate({ key: "pii", sensitivity: "top-secret" })).toEqual({ ok: false, field: "sensitivity" });
		expect(parseClassificationUpdate({ key: "pii", owner: 5 })).toEqual({ ok: false, field: "owner" });
		expect(parseClassificationUpdate({ key: "pii", owner: "x".repeat(1000) })).toEqual({ ok: false, field: "owner" });
	});
});

describe("saveClassification", () => {
	beforeEach(() => jest.clearAllMocks());

	it("writes only within the organization it is given, and reports the fields that changed", async () => {
		mocked(prisma.dataClassification.findUnique).mockResolvedValueOnce({ owner: "Old", sensitivity: null, description: "" });
		const { changed } = await saveClassification("org_a", "user_a", { key: "pii", owner: "New" });
		expect(changed).toEqual(["owner"]);
		const args = mocked(prisma.dataClassification.upsert).mock.calls[0][0];
		expect(args.where).toEqual({ organisationId_key: { organisationId: "org_a", key: "pii" } });
		expect(args.create).toMatchObject({ organisationId: "org_a", key: "pii", owner: "New", updatedByUserId: "user_a" });
	});

	it("writes nothing when nothing changed", async () => {
		mocked(prisma.dataClassification.findUnique).mockResolvedValueOnce({ owner: "Same", sensitivity: "restricted", description: "" });
		expect((await saveClassification("org_a", null, { key: "pii", owner: "Same", sensitivity: "restricted" })).changed).toEqual([]);
		expect(prisma.dataClassification.upsert).not.toHaveBeenCalled();
	});
});

describe("lineageEvidence", () => {
	it("counts flows by classification and lists sensitive classifications seen without an owner, naming no node", async () => {
		mocked(readLineageFlows).mockResolvedValueOnce({ flows, unavailable: [] });
		mocked(prisma.dataClassification.findMany).mockResolvedValueOnce([{ key: "pii", owner: "DPO", sensitivity: null, description: "", updatedAt: null }]);
		const e = await lineageEvidence("cfg_a", { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-10T00:00:00Z") });
		expect(mocked(readLineageFlows).mock.calls[0][2]).toEqual({ origins: ["data_gateway", "mcp_gateway", "guard"] });
		expect(e).toMatchObject({ flows: 2, sensitiveFlows: 2 });
		expect(e.unowned.sort()).toEqual(["email", "employee_id"]);
		const text = JSON.stringify(e);
		for (const name of ["chatgpt", "Bot", "customers", "extension"]) expect(text).not.toContain(name);
	});

	it("fails when no origin could be read, so controls say no evidence rather than met", async () => {
		mocked(readLineageFlows).mockResolvedValueOnce({ flows: [], unavailable: ["data_gateway", "guard", "mcp_gateway"] });
		await expect(lineageEvidence("cfg_a", { start: new Date(), end: new Date() })).rejects.toThrow();
	});
});
