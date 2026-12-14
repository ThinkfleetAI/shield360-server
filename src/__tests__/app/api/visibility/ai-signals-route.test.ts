/**
 * @jest-environment node
 *
 * SHIELD: /api/visibility/ai-signals — read as the caller's own database
 * config only, narrowed to the person or computer asked for, refused without
 * a tenant, and a malformed window is a 400.
 */
const mockRead = jest.fn();
const mockTenant = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_key: string, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: (...args: unknown[]) => mockTenant(...args) }));
jest.mock("@/lib/platform/collector/queries", () => {
	const actual = jest.requireActual("@/lib/platform/collector/queries");
	return { ...actual, readCollector: (...args: unknown[]) => mockRead(...args) };
});
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { POST } from "@/app/api/visibility/ai-signals/route";

const TENANT = "11111111-2222-3333-4444-555555555555";
const req = (body: unknown) =>
	new Request("http://localhost/api/visibility/ai-signals", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } });

beforeEach(() => {
	jest.clearAllMocks();
	mockTenant.mockResolvedValue([null, TENANT]);
	mockRead.mockImplementation(async (sql: string) =>
		sql.includes("shield360_collector_ai_runtimes")
			? [{ process: "LM Studio", app_name: "LM Studio", system_process: 0, runtimes: "llama.cpp", model_formats: "gguf", last_seen: "2026-10-14 09:00:00" }]
			: [{ provider: "azure-openai", process: "ai-sync", app_name: "", kind: "api", hosts: "contoso.openai.azure.com", by_hostname: 1, samples: 4, last_seen: "2026-10-14 09:00:00" }]
	);
});

describe("POST /api/visibility/ai-signals", () => {
	it("reads the caller's tenant, narrowed to the person asked for", async () => {
		const res = await POST(req({ timeLimit: { start: "2026-10-01 00:00:00", end: "2026-10-14 23:59:59" }, userName: "o'brien" }));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data[0].network[0]).toEqual({
			app: "ai-sync",
			process: "ai-sync",
			provider: "azure-openai",
			kind: "api",
			hosts: ["contoso.openai.azure.com"],
			byHostname: true,
			samples: 4,
			lastSeen: "2026-10-14 09:00:00",
		});
		expect(data[0].onDevice[0]).toMatchObject({ app: "LM Studio", runtimes: ["llama.cpp"], modelFormats: ["gguf"], system: false });
		expect(mockRead).toHaveBeenCalledTimes(2);
		for (const [sql, tenant] of mockRead.mock.calls) {
			expect(tenant).toBe(TENANT);
			expect(sql).toContain(`= '${TENANT}'`);
			expect(sql).toContain("AND user_name = 'o\\'brien'");
		}
	});

	it("refuses a caller with no database config, reading nothing", async () => {
		mockTenant.mockResolvedValue(["Unauthorized", null]);
		const res = await POST(req({}));
		expect(res.status).toBe(401);
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("answers a window that ends before it starts with 400", async () => {
		const res = await POST(req({ timeLimit: { start: "2026-10-14 00:00:00", end: "2026-10-01 00:00:00" } }));
		expect(res.status).toBe(400);
		expect(mockRead).not.toHaveBeenCalled();
	});
});
