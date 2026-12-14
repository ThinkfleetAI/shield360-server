/**
 * @jest-environment node
 *
 * SHIELD: Shield360 for Microsoft 365 — "Request approval" and the EU AI Act
 * Art. 5 screening. The add-in reads the questions from Shield360's catalog,
 * sends the answers with the request, and they are read exactly as the web
 * form's are: malformed is 400, a flagged practice is recorded but cannot be
 * approved, and a request sent without answers is held, with the requester
 * asked to answer it and a link straight to the questions.
 */
const mockSessions = { findUnique: jest.fn(), update: jest.fn(async () => ({})) };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { officeAddinSession: mockSessions };
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
	principalForBoundConfig: jest.fn(),
}));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (h: unknown) => h }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/governance/intake", () => ({
	...jest.requireActual("@/lib/platform/governance/intake/input"),
	createIntake: jest.fn(),
}));
jest.mock("@/lib/platform/governance/intake/alerts", () => ({ alertSubmitted: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/governance/intake/screening", () => ({
	...jest.requireActual("@/lib/platform/governance/intake/screening"),
	notifyScreeningNeeded: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Intake from "@/app/api/office-addin/intake/route";
import * as Screening from "@/app/api/office-addin/screening/route";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { PROHIBITED_PRACTICES } from "@/lib/platform/governance/eu-ai-act/types";
import { createIntake } from "@/lib/platform/governance/intake";
import { notifyScreeningNeeded } from "@/lib/platform/governance/intake/screening";
import { principalForBoundConfig } from "@/lib/rbac/permissions";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const m = getMessage();
const TOKEN = `s360oa_${"A".repeat(43)}`;
const live = { id: "sess_1", userId: "user_ana", databaseConfigId: "cfg_ana", host: "word", expiresAt: new Date(Date.now() + 86_400_000), revokedAt: null, lastUsedAt: new Date() };
const asMember = (permissions: string[]) =>
	mocked(principalForBoundConfig).mockResolvedValue({ kind: "user", userId: "user_ana", organisationId: "org_a", roleKey: "member", permissions: new Set(permissions) });
const call = (path: string, init: { method?: string; body?: unknown; raw?: string } = {}) =>
	new Request(`http://localhost${path}`, {
		method: init.method || "GET",
		headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
		body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
	});

const CLEAR = Object.fromEntries(PROHIBITED_PRACTICES.map((p) => [p, false])) as Record<string, boolean>;
const BODY = { name: "Perplexity", vendor: "perplexity", purpose: "Market research", justification: "Faster research", dataCategories: [], host: "word" };
const submit = async (body: unknown) => {
	const response = await Intake.POST(call("/api/office-addin/intake", { method: "POST", ...(typeof body === "string" ? { raw: body } : { body }) }));
	return { status: response.status, json: await response.json() };
};

beforeEach(() => {
	jest.clearAllMocks();
	mockSessions.findUnique.mockResolvedValue(live);
	asMember(["organisation.read", "intake.submit"]);
	mocked(createIntake).mockImplementation(async (_tenant: string, input: { prohibitedScreening?: unknown }) => [
		null,
		{ id: "req1", requesterUserId: "user_ana", name: "Perplexity", status: "submitted", assetType: "tool", dataCategories: [], requestedDays: 90, ...(input.prohibitedScreening ? { prohibitedScreening: input.prohibitedScreening } : {}) },
	]);
});

describe("GET /api/office-addin/screening", () => {
	it("gives the eight questions from the catalog, in Art. 5(1) order", async () => {
		const response = await Screening.GET(call("/api/office-addin/screening"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.title).toBe(m.EU_SCREENING_TITLE);
		expect(data.questions).toEqual(PROHIBITED_PRACTICES.map((key) => ({ key, question: m.EU_PROHIBITED_QUESTIONS[key] })));
	});

	it("is refused to a role that may not submit AI requests", async () => {
		asMember(["organisation.read"]);
		expect((await Screening.GET(call("/api/office-addin/screening"))).status).toBe(403);
	});
});

describe("POST /api/office-addin/intake with the screening", () => {
	it("files the answers with the request, in the caller's own environment", async () => {
		const { status, json } = await submit({ ...BODY, prohibitedScreening: CLEAR, databaseConfigId: "cfg_other" });
		expect(status).toBe(201);
		expect(mocked(createIntake)).toHaveBeenCalledWith("cfg_ana", expect.objectContaining({ prohibitedScreening: { answers: CLEAR, flagged: [] } }), "user_ana");
		expect(json.data).toMatchObject({ request: { id: "req1" }, screening: "clear", screeningLink: null, link: "/compliance/ai-requests?request=req1", summary: m.INTAKE_CHANNEL_FILED("Perplexity") });
		expect(mocked(recordAuditEvent)).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ surface: "office_addin", screening: "clear" }) }));
	});

	it("records a request whose answers flag a prohibited practice, and says it cannot be approved", async () => {
		const { status, json } = await submit({ ...BODY, prohibitedScreening: { ...CLEAR, emotion_workplace_education: true } });
		expect(status).toBe(201);
		expect(json.data.screening).toBe("flagged");
		expect(json.data.flagged).toEqual([m.EU_PROHIBITED_SHORT.emotion_workplace_education]);
		expect(json.data.summary).toMatch(/cannot be approved/);
	});

	it.each([
		["one answer missing", (() => {
			const { manipulation: _m, ...rest } = CLEAR;
			return rest;
		})()],
		["an answer that is not yes or no", { ...CLEAR, social_scoring: "no" }],
		["an unknown question", { ...CLEAR, extra: false }],
		["not an object", "all no"],
	])("answers 400 to a malformed screening (%s), filing nothing", async (_why, screening) => {
		const { status, json } = await submit({ ...BODY, prohibitedScreening: screening });
		expect(status).toBe(400);
		expect(typeof json.err).toBe("string");
		expect(createIntake).not.toHaveBeenCalled();
	});

	it("answers 400 to malformed JSON", async () => {
		expect((await submit("{nope")).status).toBe(400);
	});

	it("files a request sent without the screening as held, asks the requester, and links to the questions", async () => {
		const { status, json } = await submit(BODY);
		expect(status).toBe(201);
		expect(json.data).toMatchObject({ screening: "missing", screeningLink: "/compliance/ai-requests?request=req1&screening=1", linkTitle: m.INTAKE_CHANNEL_ANSWER_SCREENING });
		expect(mocked(notifyScreeningNeeded)).toHaveBeenCalledWith("cfg_ana", expect.objectContaining({ id: "req1" }));
	});

	it("is refused to a role that may not submit AI requests", async () => {
		asMember(["organisation.read"]);
		expect((await submit({ ...BODY, prohibitedScreening: CLEAR })).status).toBe(403);
		expect(createIntake).not.toHaveBeenCalled();
	});
});
