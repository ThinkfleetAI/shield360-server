/**
 * @jest-environment node
 *
 * SHIELD: an empty vault id names no secret; it is answered without asking
 * ClickHouse, which would fail with CANNOT_PARSE_UUID and log an error.
 */
const mockCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ dataCollector: (...a: unknown[]) => mockCollector(...a) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ email: "a@b.example" })) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { getSecretById } from "@/lib/platform/vault";

describe("getSecretById", () => {
	it.each([[""], ["   "]])("answers %j with nothing, without querying", async (id) => {
		expect(await getSecretById(id, "cfg_1")).toEqual({ data: [] });
		expect(mockCollector).not.toHaveBeenCalled();
	});
});
