/**
 * @jest-environment node
 */

// SHIELD: interaction records — what ingest keeps of an interaction, how the
// Interactions page reads them, and where they flow next (SIEM, legal holds).

let storeContent = false;
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async (tenantId: string) => ({
		tenantId,
		organisationId: null,
		settings: { storeContent, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: true, maskPii: true },
		contentCapture: "full",
	})),
}));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { narrowCollectorEvent } from "@/lib/platform/collector/collection-filter";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import {
	getInteractionContent,
	getInteractionsReport,
	interactionsCsv,
	interactionsJsonl,
	parseInteractionFilters,
	readInteractionsForExport,
} from "@/lib/platform/compliance/ai-interactions";
import { HOLD_SOURCES, holdSourceLabel } from "@/lib/platform/compliance/hold-sources";
import { AI_INTERACTION_CONTENT_RETENTION_DAYS, AI_INTERACTION_RETENTION_DAYS } from "@/lib/platform/retention/periods";
import { interactionToOcsf } from "@/lib/platform/siem/ocsf";
import { interactionQuery, streamsFor } from "@/lib/platform/siem/sources";
import { isSiemCategory } from "@/lib/platform/siem/types";

const read = intelligenceDataCollector as jest.Mock;
const insert = connectorDataCollector as jest.Mock;
const window = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-08T00:00:00Z") };
const TENANT = "11111111-2222-4333-8444-555555555555";
const queries = () => read.mock.calls.map(([params]) => params.query as string);

beforeEach(() => {
	jest.clearAllMocks();
	storeContent = false;
	read.mockResolvedValue({ data: [], err: null });
	insert.mockResolvedValue({ err: null });
});

function interaction(attrs: Record<string, string> = {}) {
	return {
		name: COLLECTOR_EVENTS.aiInteraction,
		time: "2026-10-02T10:00:00.000Z",
		attrs: {
			"shield360.interaction.id": "0b8f2c1e-1111-4222-8333-444455556666",
			"shield360.interaction.source": "extension",
			"shield360.interaction.client": "gemini-web",
			"shield360.interaction.site": "gemini.google.com",
			"shield360.interaction.account_type": "personal",
			"gen_ai.request.model": "2.5 Pro",
			"shield360.interaction.prompt_length": "64",
			"shield360.interaction.attachment_count": "1",
			"shield360.interaction.attachment_types": "pdf,../x",
			"shield360.interaction.kinds": "email,Bad Kind",
			"shield360.interaction.decision": "allowed",
			"shield360.interaction.sent": "true",
			"shield360.interaction.prompt": "mail jane.doe@example.com about it",
			"shield360.interaction.response": "Sure.",
			"user.name": "ana@acme.com",
			...attrs,
		},
	};
}

async function ingestOne(event = interaction()) {
	await ingestCollectorEvents({ events: [event], resource: { "host.name": "browser:1" }, tenantId: TENANT, collectorId: "c1" });
	const call = insert.mock.calls.find(([params]) => params.table === COLLECTOR_TABLES.aiInteractions);
	return call![0].values[0] as Record<string, string | number>;
}

describe("ingest", () => {
	it("keeps the record without its text when the organization does not store content", async () => {
		const row = await ingestOne();
		expect(row).toMatchObject({
			event_id: "0b8f2c1e-1111-4222-8333-444455556666",
			database_config_id: TENANT,
			collector_id: "c1",
			client: "gemini-web",
			account_type: "personal",
			model: "2.5 Pro",
			prompt_length: 64,
			attachment_count: 1,
			attachment_types: "pdf",
			kinds: "email",
			decision: "allowed",
			sent: 1,
			prompt: "",
			response: "",
			user_name: "ana@acme.com",
		});
	});

	it("keeps the text, masked again, when it does", async () => {
		storeContent = true;
		const row = await ingestOne();
		expect(row.prompt).not.toContain("jane.doe@example.com");
		expect(String(row.prompt)).toContain("mail ");
		expect(row.response).toBe("Sure.");
	});

	it("keeps up to 32,000 characters, past the ingest-wide cap", async () => {
		storeContent = true;
		const row = await ingestOne(interaction({ "shield360.interaction.prompt": "word ".repeat(10_000) }));
		expect(String(row.prompt).length).toBe(32_000);
	});

	it("drops the text below full content capture for the person", () => {
		const levels = { browsing: "full", network: "fingerprints", contentCapture: "metadata_only", aiSoftware: "on" } as const;
		const out = narrowCollectorEvent(COLLECTOR_EVENTS.aiInteraction, interaction().attrs, levels)!;
		expect(out.changed).toBe(true);
		expect(out.attrs["shield360.interaction.prompt"]).toBeUndefined();
		expect(out.attrs["shield360.interaction.response"]).toBeUndefined();
		expect(out.attrs["shield360.interaction.kinds"]).toBe("email,Bad Kind");
	});
});

describe("table", () => {
	const schema = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.aiInteractions)!;

	it("keeps rows for a year and text for 90 days", () => {
		const ddl = createTableQuery(schema);
		expect(ddl).toContain(`CREATE TABLE IF NOT EXISTS ${COLLECTOR_TABLES.aiInteractions} (`);
		expect(ddl).toContain(`prompt String TTL toDateTime(occurred_at) + INTERVAL ${AI_INTERACTION_CONTENT_RETENTION_DAYS} DAY`);
		expect(ddl).toContain(`response String TTL toDateTime(occurred_at) + INTERVAL ${AI_INTERACTION_CONTENT_RETENTION_DAYS} DAY`);
		expect(ddl).toContain(`TTL toDateTime(occurred_at) + INTERVAL ${AI_INTERACTION_RETENTION_DAYS} DAY DELETE`);
		expect(ddl).toContain("ORDER BY (database_config_id, occurred_at, event_id)");
		expect(ddl).toContain("ReplacingMergeTree(ingested_at)");
	});

	it("leaves every other table's DDL without column TTLs", () => {
		// SHIELD: runtime protection — a RASP event's snippet also ages out before its row.
		const ownTtl = new Set<string>([COLLECTOR_TABLES.raspEvents]);
		for (const s of COLLECTOR_SCHEMA.filter((x) => x !== schema && !ownTtl.has(x.table))) expect(createTableQuery(s)).not.toMatch(/String TTL/);
	});

	it("is a legal-hold source, named for a reviewer", () => {
		const source = HOLD_SOURCES.find((s) => s.table === COLLECTOR_TABLES.aiInteractions)!;
		expect(source.tenant).toBe("column");
		expect(source.timeColumn).toBe("occurred_at");
		expect(source.predicate(["'ana@acme.com'"], [])).toBe("(user_name IN ('ana@acme.com'))");
		expect(holdSourceLabel(COLLECTOR_TABLES.aiInteractions)).toBe("AI interactions");
	});
});

describe("Interactions page", () => {
	it("reads only the tenant's rows, with well-formed filters escaped", async () => {
		const filters = parseInteractionFilters({ userName: "o'brien", client: "x'; DROP", decision: "approved", kind: "email", accountType: "personal", q: "gem'", withContent: true });
		expect(filters).toMatchObject({ userName: "o'brien", client: undefined, decision: undefined, kind: "email", accountType: "personal", withContent: true });
		await getInteractionsReport(TENANT, window, filters);
		for (const q of queries()) {
			expect(q).toContain(`database_config_id = '${TENANT}'`);
			expect(q).toContain("user_name = 'o\\'brien'");
			expect(q).toContain("positionCaseInsensitive(model, 'gem\\'')");
			expect(q).toContain("(prompt != '' OR response != '')");
		}
	});

	it("never selects the text for the list", async () => {
		await getInteractionsReport(TENANT, window, {});
		for (const q of queries()) expect(q).not.toMatch(/SELECT[^]*\bprompt,|\bresponse,/);
	});

	it("opens one record's text by a valid id only", async () => {
		expect(await getInteractionContent(TENANT, "x' OR 1=1")).toBeNull();
		expect(read).not.toHaveBeenCalled();
		read.mockResolvedValueOnce({ data: [{ prompt: "hi [EMAIL_1]", response: "", content_truncated: 0 }], err: null });
		expect(await getInteractionContent(TENANT, "0b8f2c1e-1111-4222-8333-444455556666")).toEqual({
			eventId: "0b8f2c1e-1111-4222-8333-444455556666",
			prompt: "hi [EMAIL_1]",
			response: "",
			truncated: false,
		});
		expect(queries()[0]).toContain(`database_config_id = '${TENANT}'`);
	});

	it("exports CSV and JSON Lines, text only when asked", async () => {
		read.mockResolvedValue({
			data: [{ event_id: "e1-aaaaaaaa", occurred: "2026-10-02 10:00:00.000", user_name: "@ana", client: "grok-web", kinds: "email", decision: "blocked", sent: 0, has_prompt: 1, prompt: "x", response: "y" }],
			err: null,
		});
		const plain = await readInteractionsForExport(TENANT, window, {}, false);
		expect(queries()[0]).not.toContain(", prompt, response");
		expect(plain[0]).not.toHaveProperty("prompt");
		const csv = interactionsCsv(plain, false);
		expect(csv).toContain("'@ana");
		expect(csv).toContain("Blocked");
		expect(csv).not.toContain("Prompt,Response");
		const full = await readInteractionsForExport(TENANT, window, {}, true);
		expect(queries()[1]).toContain(", prompt, response");
		expect(interactionsCsv(full, true)).toContain("Prompt,Response");
		expect(JSON.parse(interactionsJsonl(full).trim())).toMatchObject({ eventId: "e1-aaaaaaaa", prompt: "x", response: "y" });
		expect(interactionsJsonl([])).toBe("");
	});
});

describe("SIEM", () => {
	const ctx = { organisationId: "org1", databaseConfigId: TENANT };

	it("has an ai_interaction category, read per environment", () => {
		expect(isSiemCategory("ai_interaction")).toBe(true);
		const streams = streamsFor(["ai_interaction"], [{ id: TENANT, projectId: "p1", environment: "production" }]);
		expect(streams).toEqual([expect.objectContaining({ kind: "interaction", key: `interaction.${TENANT}`, databaseConfigId: TENANT })]);
	});

	it("reads after the cursor and never selects the text", () => {
		const q = interactionQuery(TENANT, { t: "2026-10-02T00:00:00.000Z", id: "x'" }, 100);
		expect(q).toContain(`FROM ${COLLECTOR_TABLES.aiInteractions} FINAL`);
		expect(q).toContain(`database_config_id = '${TENANT}'`);
		expect(q).toContain("'x\\''");
		expect(q).toContain("prompt != '' OR response != '' AS content_stored");
		expect(q).not.toMatch(/,\s*prompt,|,\s*response,/);
	});

	it("maps an interaction to OCSF API Activity, metadata only", () => {
		const e = interactionToOcsf(
			{ event_id: "e1", occurred_ms: 1_791_000_000_000, client: "gemini-web", site: "gemini.google.com", kinds: "email", decision: "warned-sent", sent: 1, content_stored: 1, user_name: "ana@acme.com", attachment_types: "pdf", prompt_length: 64 },
			ctx
		);
		expect(e.category).toBe("ai_interaction");
		expect(e.kind).toBe("ai_interaction.warned-sent");
		expect(e.severity).toBe("low");
		expect(e.ocsf).toMatchObject({ class_uid: 6003, activity_id: 1, type_uid: 600301 });
		const shield = (e.ocsf.unmapped as { shield360: Record<string, unknown> }).shield360;
		expect(shield).toMatchObject({ site: "gemini.google.com", kinds: ["email"], decision: "warned-sent", content_stored: true, prompt_length: 64 });
		expect(JSON.stringify(e)).not.toMatch(/"(prompt|response)":/);
		expect(interactionToOcsf({ event_id: "e1", occurred_ms: 1, decision: "blocked", sent: 0 }, ctx).severity).toBe("medium");
		expect(interactionToOcsf({ event_id: "e1", occurred_ms: 1, decision: "allowed", sent: 1 }, ctx).severity).toBe("informational");
	});
});
