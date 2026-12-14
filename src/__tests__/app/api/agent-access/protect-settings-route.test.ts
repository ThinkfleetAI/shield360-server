/**
 * @jest-environment node
 */
// SHIELD: Shield Protect settings — the mode and (gateway data protection)
// the sensitive-data switch: each saved on its own, anything else refused.

jest.mock("@/lib/rbac/current", () => ({ withCurrentOrganisationPermission: jest.fn((_p: unknown, handler: unknown) => handler) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/app/api/agent-access/shared", () => ({ adminContext: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/protect/mode", () => ({
	...jest.requireActual("@/lib/platform/agent-gateway/protect/mode"),
	readProtectSettings: jest.fn(),
	saveProtectSettings: jest.fn().mockResolvedValue({ mode: "observe", sensitiveData: "on", updatedAt: null, updatedByUserId: "u1" }),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { adminContext } from "@/app/api/agent-access/shared";
import { saveProtectSettings } from "@/lib/platform/agent-gateway/protect/mode";
import { PUT } from "@/app/api/agent-access/protect/settings/route";

const put = (body: string) => new Request("http://localhost/api/agent-access/protect/settings", { method: "PUT", body, headers: { "content-type": "application/json" } });

beforeEach(() => {
	jest.clearAllMocks();
	(adminContext as jest.Mock).mockResolvedValue({ tenantId: "cfg1", userId: "u1" });
});

it("saves the sensitive-data switch on its own, in the session's tenant", async () => {
	expect((await PUT(put('{"sensitiveData":"on"}'))).status).toBe(200);
	expect(saveProtectSettings).toHaveBeenCalledWith("cfg1", { sensitiveData: "on" }, "u1");
});

it("saves the mode on its own, as before", async () => {
	await PUT(put('{"mode":"enforced"}'));
	expect(saveProtectSettings).toHaveBeenCalledWith("cfg1", { mode: "enforced" }, "u1");
});

it("refuses an unknown value, an empty change and malformed JSON", async () => {
	for (const body of ['{"sensitiveData":"maybe"}', '{"mode":"loose"}', "{}", "{nope"]) {
		expect((await PUT(put(body))).status).toBe(400);
	}
	expect(saveProtectSettings).not.toHaveBeenCalled();
});
