/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: jest.fn((_a: unknown, h: unknown) => h) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/audit/record", () => ({ organisationOfConfig: jest.fn() }));
jest.mock("@/lib/alerts/channels/send", () => ({ sendToChannel: jest.fn() }));
jest.mock("@/lib/alerts/channels/format", () => ({ appBaseUrl: () => "https://app.example.com" }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/cost-of-code/patterns", () => ({ readCostPatterns: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { alertChannel: { findMany: jest.fn(), findFirst: jest.fn() } } }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: jest.fn(),
	allowsOrganisationWide: jest.fn((g: { permissions: string[] }, key: string) => g.permissions.includes(key)),
}));
jest.mock("@/lib/ratelimit/limiter", () => {
	const consume = jest.fn();
	return { getLimiter: () => ({ consume }), __consume: consume };
});
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { withRouteAccess } from "@/lib/access/route-access";
import { GET, POST } from "@/app/api/costs/code/patterns/send/route";
import { sendToChannel } from "@/lib/alerts/channels/send";
import { organisationOfConfig } from "@/lib/audit/record";
import { recordAuditEvent } from "@/lib/audit/route";
import * as en from "@/constants/messages/en";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readCostPatterns } from "@/lib/platform/cost-of-code/patterns";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";

const consume = (require("@/lib/ratelimit/limiter") as { __consume: jest.Mock }).__consume;
// Recorded when the route module loaded, before any test clears the mocks.
const accessCalls = (withRouteAccess as jest.Mock).mock.calls.slice();
const tenant = resolveCollectorTenant as jest.Mock;
const org = organisationOfConfig as jest.Mock;
const send = sendToChannel as jest.Mock;
const audit = recordAuditEvent as jest.Mock;
const patterns = readCostPatterns as jest.Mock;
const principal = currentPrincipal as jest.Mock;
const channels = prisma.alertChannel as unknown as { findMany: jest.Mock; findFirst: jest.Mock };

const FP = "f".repeat(32);
const finding = { fingerprint: FP, app: "shop", ruleId: "cost.select-star", title: "SELECT * reads every column", severity: "LOW", file: "src/a.ts", line: 3, target: "repo", commit: null, scannedAt: "", runtime: null };
const post = (body: unknown) => new Request("http://localhost/api/costs/code/patterns/send", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

beforeEach(() => {
	jest.clearAllMocks();
	tenant.mockResolvedValue([null, "cfg_a"]);
	org.mockResolvedValue("org_1");
	principal.mockResolvedValue({ userId: "u1", permissions: ["costs.read", "costs.manage"] });
	consume.mockResolvedValue({ allowed: true, remaining: 19, resetMs: 60_000 });
	patterns.mockResolvedValue({ findings: [finding] });
	channels.findFirst.mockResolvedValue({ id: "ch_1", organisationId: "org_1", name: "Eng tickets", type: "webhook", config: {}, secret: null });
	channels.findMany.mockResolvedValue([{ id: "ch_1", name: "Eng tickets", type: "webhook" }]);
	send.mockResolvedValue({ ok: true });
});

describe("/api/costs/code/patterns/send", () => {
	it("lists with costs.read and sends with costs.manage, on the current database config", () => {
		expect(accessCalls).toEqual([
			["costs.read", expect.any(Function), { requireDbConfig: true }],
			["costs.manage", expect.any(Function), { requireDbConfig: true }],
		]);
	});

	it("lists only the organisation's enabled channels, and says whether the caller may send", async () => {
		const res = await GET(new Request("http://localhost/api/costs/code/patterns/send"));
		expect(await res.json()).toEqual({ data: { channels: [{ id: "ch_1", name: "Eng tickets", type: "webhook" }], canSend: true } });
		expect(channels.findMany.mock.calls[0][0].where).toEqual({ organisationId: "org_1", enabled: true });
		principal.mockResolvedValue({ userId: "u1", permissions: ["costs.read"] });
		expect((await (await GET(new Request("http://localhost/x"))).json()).data.canSend).toBe(false);
	});

	it("sends the caller's own finding to their organisation's channel as a ticket, and audits it", async () => {
		const res = await POST(post({ fingerprint: FP, channelId: "ch_1" }));
		expect(res.status).toBe(200);
		expect(patterns).toHaveBeenCalledWith("cfg_a");
		expect(channels.findFirst.mock.calls[0][0].where).toEqual({ id: "ch_1", organisationId: "org_1", enabled: true });
		const message = send.mock.calls[0][1];
		expect(message).toMatchObject({ kind: "cost_pattern", severity: "info", url: "https://app.example.com/costs?tab=code" });
		expect(message.title).toBe(en.COST_FIX_TICKET_TITLE("SELECT * reads every column", "src/a.ts:3"));
		expect(message.body).toContain(en.COST_FIX_SELECT_STAR_HOW);
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "costs.code.pattern.send", targetId: "ch_1", metadata: expect.objectContaining({ outcome: "success", tenantId: "cfg_a" }) }));
	});

	it("answers 400 for malformed JSON or bad ids before resolving anything", async () => {
		expect((await POST(post("{nope"))).status).toBe(400);
		expect((await POST(post({ fingerprint: "xyz", channelId: "ch_1" }))).status).toBe(400);
		expect((await POST(post({ fingerprint: FP, channelId: "bad id!" }))).status).toBe(400);
		expect(tenant).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it("answers 404 for a finding or channel outside the caller's project or organisation", async () => {
		channels.findFirst.mockResolvedValue(null);
		expect((await POST(post({ fingerprint: FP, channelId: "ch_other" }))).status).toBe(404);
		channels.findFirst.mockResolvedValue({ id: "ch_1", organisationId: "org_1", name: "x", type: "webhook", config: {}, secret: null });
		patterns.mockResolvedValue({ findings: [] });
		expect((await POST(post({ fingerprint: FP, channelId: "ch_1" }))).status).toBe(404);
		expect(send).not.toHaveBeenCalled();
	});

	it("rate limits, and reports a failed delivery without its detail", async () => {
		consume.mockResolvedValueOnce({ allowed: false, remaining: 0, resetMs: 30_000 });
		const limited = await POST(post({ fingerprint: FP, channelId: "ch_1" }));
		expect(limited.status).toBe(429);
		expect(limited.headers.get("Retry-After")).toBe("30");
		send.mockResolvedValue({ ok: false, error: "HTTP 500 from hooks.example.com/secret-path" });
		const failed = await POST(post({ fingerprint: FP, channelId: "ch_1" }));
		expect(failed.status).toBe(502);
		expect(JSON.stringify(await failed.json())).not.toContain("secret-path");
		expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ outcome: "failure" }) }));
	});
});
