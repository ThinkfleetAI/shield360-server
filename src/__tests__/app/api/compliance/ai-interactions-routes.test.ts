/**
 * @jest-environment node
 */

// SHIELD: interaction records — who may list, export and open AI interactions,
// and only in their own environment.

jest.mock("@/lib/rbac/permissions", () => {
	const actual = jest.requireActual("@/lib/rbac/permissions");
	return { ...actual, currentPrincipal: jest.fn() };
});
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/audit/route", () => ({
	withAccessLog: (event: string, handler: unknown, describe?: unknown) => Object.assign(handler as object, { accessEvent: event, describe }),
	reportScope: jest.fn(() => ({ metadata: {} })),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/compliance/ai-interactions", () => ({
	...jest.requireActual("@/lib/platform/compliance/ai-interactions"),
	getInteractionsReport: jest.fn(),
	readInteractionsForExport: jest.fn(),
	getInteractionContent: jest.fn(),
}));

import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getInteractionContent, getInteractionsReport, readInteractionsForExport } from "@/lib/platform/compliance/ai-interactions";
import { POST as LIST } from "@/app/api/compliance/ai-interactions/route";
import { POST as EXPORT } from "@/app/api/compliance/ai-interactions/export/route";
import { POST as CONTENT } from "@/app/api/compliance/ai-interactions/content/route";

const roleGrants = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { userId: "u1", organisationId: "org1", roleKey: "custom", permissions } : null);

const WINDOW = { timeLimit: { start: "2026-10-01T00:00:00Z", end: "2026-10-08T00:00:00Z" } };
const post = (url: string, body: string) => new Request(`http://localhost${url}`, { method: "POST", body, headers: { "Content-Type": "application/json" } });
const EVENT_ID = "0b8f2c1e-1111-4222-8333-444455556666";
// The unit tests' Response polyfill keeps the body as given: text for a file.
const textOf = async (res: Response) => String(await (res as unknown as { json(): Promise<unknown> }).json());

const ROW = {
	eventId: EVENT_ID,
	occurredAt: "2026-10-02 10:00:00.000",
	userName: "ana@acme.com",
	hostName: "browser:1",
	environment: "",
	source: "extension",
	client: "gemini-web",
	site: "gemini.google.com",
	accountType: "personal",
	model: "2.5 Pro",
	promptLength: 42,
	attachmentCount: 1,
	attachmentTypes: ["pdf"],
	kinds: ["email"],
	decision: "warned-sent",
	sent: true,
	policyVersion: "v1",
	hasPrompt: true,
	hasResponse: false,
	responseLength: 0,
	contentTruncated: false,
};

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "tenant-a"]);
	(getInteractionsReport as jest.Mock).mockResolvedValue({ summary: { interactions: 1 }, rows: [] });
	(readInteractionsForExport as jest.Mock).mockImplementation(async (_t, _w, _f, withContent: boolean) => [withContent ? { ...ROW, prompt: "hello [EMAIL_1]", response: "" } : ROW]);
	(getInteractionContent as jest.Mock).mockResolvedValue({ eventId: EVENT_ID, prompt: "hello [EMAIL_1]", response: "hi", truncated: false });
});

describe("POST /api/compliance/ai-interactions", () => {
	const url = "/api/compliance/ai-interactions";

	it("refuses a caller who is not signed in, or whose role cannot view data protection", async () => {
		as(null);
		expect((await LIST(post(url, JSON.stringify(WINDOW)))).status).toBe(401);
		as(roleGrants("member"));
		expect((await LIST(post(url, JSON.stringify(WINDOW)))).status).toBe(403);
		expect(getInteractionsReport).not.toHaveBeenCalled();
	});

	it("reads the caller's own environment, whatever the body names", async () => {
		for (const role of ["compliance", "analyst", "viewer", "admin"]) {
			as(roleGrants(role));
			const res = await LIST(post(url, JSON.stringify({ ...WINDOW, tenantId: "tenant-b", databaseConfigId: "tenant-b" })));
			expect(res.status).toBe(200);
		}
		for (const call of (getInteractionsReport as jest.Mock).mock.calls) expect(call[0]).toBe("tenant-a");
	});

	it("answers malformed JSON and bad windows with 400", async () => {
		as(roleGrants("compliance"));
		expect((await LIST(post(url, "{not json"))).status).toBe(400);
		expect((await LIST(post(url, "[1,2]"))).status).toBe(400);
		expect((await LIST(post(url, JSON.stringify({ timeLimit: { start: "2026-10-08", end: "2026-10-01" } })))).status).toBe(400);
		expect(getInteractionsReport).not.toHaveBeenCalled();
	});

	it("refuses a caller with no database config for the current project", async () => {
		as(roleGrants("compliance"));
		(resolveCollectorTenant as jest.Mock).mockResolvedValue(["No database config present!", null]);
		expect((await LIST(post(url, JSON.stringify(WINDOW)))).status).toBe(403);
	});

	it("is recorded in the audit log as a read", () => {
		expect((LIST as unknown as { accessEvent: string }).accessEvent).toBe("compliance.ai-interactions.read");
	});
});

describe("POST /api/compliance/ai-interactions/export", () => {
	const url = "/api/compliance/ai-interactions/export";

	it("needs the data protection export permission", async () => {
		as(roleGrants("viewer"));
		expect((await EXPORT(post(url, JSON.stringify(WINDOW)))).status).toBe(403);
		expect(readInteractionsForExport).not.toHaveBeenCalled();
	});

	it("exports metadata as CSV by default, with formulas defused and no text", async () => {
		as(roleGrants("compliance"));
		(readInteractionsForExport as jest.Mock).mockResolvedValueOnce([{ ...ROW, userName: "=HYPERLINK(1)" }]);
		const res = await EXPORT(post(url, JSON.stringify(WINDOW)));
		expect(res.status).toBe(200);
		const csv = await textOf(res);
		expect(csv).toContain("'=HYPERLINK(1)");
		expect(csv).not.toContain("Prompt,Response");
		expect((readInteractionsForExport as jest.Mock).mock.calls[0][0]).toBe("tenant-a");
		expect((readInteractionsForExport as jest.Mock).mock.calls[0][3]).toBe(false);
	});

	it("exports JSON Lines", async () => {
		as(roleGrants("compliance"));
		const res = await EXPORT(post(url, JSON.stringify({ ...WINDOW, format: "json" })));
		const lines = (await textOf(res)).trim().split("\n").map((l) => JSON.parse(l));
		expect(lines[0]).toMatchObject({ eventId: EVENT_ID, decision: "warned-sent" });
		expect(lines[0].prompt).toBeUndefined();
	});

	it("includes stored text only for a caller allowed to read it", async () => {
		as(roleGrants("compliance").filter((p) => p !== "compliance.interactions.content"));
		expect((await EXPORT(post(url, JSON.stringify({ ...WINDOW, includeContent: true })))).status).toBe(403);
		expect(readInteractionsForExport).not.toHaveBeenCalled();
		as(roleGrants("compliance"));
		const res = await EXPORT(post(url, JSON.stringify({ ...WINDOW, includeContent: true })));
		expect(res.status).toBe(200);
		expect(await textOf(res)).toContain("hello [EMAIL_1]");
		expect((readInteractionsForExport as jest.Mock).mock.calls[0][3]).toBe(true);
	});

	it("records the format and whether text was included", () => {
		const describe = (EXPORT as unknown as { describe: (b: Record<string, unknown>) => { metadata: Record<string, unknown> } }).describe;
		expect(describe({ format: "json", includeContent: true }).metadata).toMatchObject({ format: "json", includeContent: true });
	});

	it("answers malformed JSON with 400", async () => {
		as(roleGrants("compliance"));
		expect((await EXPORT(post(url, "{nope"))).status).toBe(400);
	});
});

describe("POST /api/compliance/ai-interactions/content", () => {
	const url = "/api/compliance/ai-interactions/content";

	it("is for administrators and compliance officers only", async () => {
		for (const role of ["viewer", "analyst", "member"]) {
			as(roleGrants(role));
			expect((await CONTENT(post(url, JSON.stringify({ eventId: EVENT_ID })))).status).toBe(403);
		}
		expect(getInteractionContent).not.toHaveBeenCalled();
		for (const role of ["compliance", "admin"]) {
			as(roleGrants(role));
			const res = await CONTENT(post(url, JSON.stringify({ eventId: EVENT_ID })));
			expect(res.status).toBe(200);
			expect(((await res.json()) as { data: { prompt: string } }).data.prompt).toBe("hello [EMAIL_1]");
		}
		expect((getInteractionContent as jest.Mock).mock.calls.every((c) => c[0] === "tenant-a")).toBe(true);
	});

	it("validates the id and the JSON", async () => {
		as(roleGrants("compliance"));
		expect((await CONTENT(post(url, "{bad"))).status).toBe(400);
		expect((await CONTENT(post(url, JSON.stringify({ eventId: "x' OR 1=1" })))).status).toBe(400);
		expect(getInteractionContent).not.toHaveBeenCalled();
	});

	it("says when there is no record, or no stored text", async () => {
		as(roleGrants("compliance"));
		(getInteractionContent as jest.Mock).mockResolvedValueOnce(null);
		expect((await CONTENT(post(url, JSON.stringify({ eventId: EVENT_ID })))).status).toBe(404);
		(getInteractionContent as jest.Mock).mockResolvedValueOnce({ eventId: EVENT_ID, prompt: "", response: "", truncated: false });
		expect((await CONTENT(post(url, JSON.stringify({ eventId: EVENT_ID })))).status).toBe(409);
	});

	it("records each reveal with the record's id, never the text", () => {
		const fn = CONTENT as unknown as { accessEvent: string; describe: (b: Record<string, unknown>) => Record<string, unknown> };
		expect(fn.accessEvent).toBe("compliance.ai-interactions.content.reveal");
		expect(fn.describe({ eventId: EVENT_ID })).toEqual({ targetType: "ai-interaction", targetId: EVENT_ID });
	});
});
