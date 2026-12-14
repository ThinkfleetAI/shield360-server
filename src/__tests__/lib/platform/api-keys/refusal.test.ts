/**
 * SHIELD: Connect an app — a refused key says why: nothing sent, an install
 * key, an agent token, not an API key, revoked, its creator removed, or unknown.
 */
const mockFind = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { aPIKeys: { findFirst: (...a: unknown[]) => mockFind(...a) } } }));

import { explainKeyRefusal, keyRefusalResponse, refusalFromShape } from "@/lib/platform/api-keys/refusal";
import * as m from "@/constants/messages/en";

beforeEach(() => mockFind.mockReset());

it("reads the kind of token from its prefix, with no lookup", async () => {
	expect(refusalFromShape(undefined)).toBe("missing");
	expect(refusalFromShape("  ")).toBe("missing");
	expect(refusalFromShape("s360i_abc")).toBe("install_key");
	expect(refusalFromShape("s360a_abc")).toBe("agent_token");
	expect(refusalFromShape("sk-openai-thing")).toBe("not_api_key");
	expect(refusalFromShape("shield360-abc=")).toBeNull();
	await explainKeyRefusal("s360i_abc");
	expect(mockFind).not.toHaveBeenCalled();
});

it("looks an API-key-shaped token up by its hash: revoked, creator removed, or unknown", async () => {
	mockFind.mockResolvedValueOnce({ isDeleted: true });
	expect(await explainKeyRefusal("shield360-abc=")).toBe("revoked");
	mockFind.mockResolvedValueOnce({ isDeleted: false });
	expect(await explainKeyRefusal("shield360-abc=")).toBe("creator_removed");
	mockFind.mockResolvedValueOnce(null);
	expect(await explainKeyRefusal("shield360-abc=")).toBe("unknown");
	const where = mockFind.mock.calls[0][0].where;
	expect(where.apiKeyHash).toMatch(/^[0-9a-f]{64}$/);
	expect(JSON.stringify(mockFind.mock.calls)).not.toContain("shield360-abc=");
});

it("answers unknown when the lookup fails", async () => {
	mockFind.mockRejectedValueOnce(new Error("db down"));
	expect(await explainKeyRefusal("shield360-abc=")).toBe("unknown");
});

it("answers 401 with the plain reason and its code, never the token", async () => {
	const response = keyRefusalResponse("install_key");
	expect(response.status).toBe(401);
	expect(await response.json()).toEqual({ err: m.INGEST_KEY_REFUSALS.install_key, reason: "install_key" });
});
