/**
 * @jest-environment node
 */
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/current", () => ({ withCurrentOrganisationPermission: (_p: string, handler: unknown) => handler }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));
jest.mock("@/lib/platform/providers/refresh", () => ({ defaultPriceFor: jest.fn() }));
jest.mock("@/utils/sanitizer", () => ({ __esModule: true, default: { sanitizeValue: (v: string) => v } }));

import { POST } from "@/app/api/openground/models/reset/route";
import { getDBConfigByUser } from "@/lib/db-config";
import { dataCollector } from "@/lib/platform/common";
import { defaultPriceFor } from "@/lib/platform/providers/refresh";

const request = (body: unknown, malformed = false) =>
	({
		json: async () => {
			if (malformed) throw new SyntaxError("bad json");
			return body;
		},
	}) as any;

beforeEach(() => {
	jest.resetAllMocks();
	(getDBConfigByUser as jest.Mock).mockResolvedValue({ id: "db-1" });
});

describe("POST /api/openground/models/reset", () => {
	it("returns 400 for malformed JSON", async () => {
		const response = await POST(request(null, true));
		expect(response.status).toBe(400);
		expect(dataCollector).not.toHaveBeenCalled();
	});

	it("returns 400 when the provider or model is missing or malformed", async () => {
		expect((await POST(request({ provider: "anthropic" }))).status).toBe(400);
		expect((await POST(request({ provider: "anthropic", model_id: "x y" }))).status).toBe(400);
		expect((await POST(request({ provider: "'; DROP", model_id: "m" }))).status).toBe(400);
	});

	it("returns 404 when the model is not in the table", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ data: [] });
		const response = await POST(request({ provider: "anthropic", model_id: "claude-opus-4-6" }));
		expect(response.status).toBe(404);
		expect(defaultPriceFor).not.toHaveBeenCalled();
	});

	it("returns 409 when no default price is known", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ data: [{ model_id: "claude-opus-4-6" }] });
		(defaultPriceFor as jest.Mock).mockResolvedValue(null);
		const response = await POST(request({ provider: "anthropic", model_id: "claude-opus-4-6" }));
		expect(response.status).toBe(409);
	});

	it("writes the default back and clears the override", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ data: [{ model_id: "claude-opus-4-6" }] });
		(defaultPriceFor as jest.Mock).mockResolvedValue({
			provider: "anthropic",
			model_id: "claude-opus-4-6",
			input_price_per_m_token: 5,
			output_price_per_m_token: 25,
			cache_read_price_per_m_token: 0.5,
			cache_creation_price_per_m_token: 6.25,
			price_source: "litellm",
		});

		const response = await POST(request({ provider: "anthropic", model_id: "claude-opus-4-6" }));

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({ success: true, model: { priceSource: "litellm", inputPricePerMToken: 5 } });
		const update = (dataCollector as jest.Mock).mock.calls.find(([, type]) => type === "exec")![0].query as string;
		expect(update).toContain("overridden_at = NULL");
		expect(update).toContain("price_source = 'litellm'");
		expect(update).toContain("input_price_per_m_token = 5");
		expect(update).toContain("WHERE provider = 'anthropic' AND model_id = 'claude-opus-4-6'");
	});

	it("returns 400 without a data source", async () => {
		(getDBConfigByUser as jest.Mock).mockResolvedValue(null);
		const response = await POST(request({ provider: "anthropic", model_id: "claude-opus-4-6" }));
		expect(response.status).toBe(400);
	});
});
