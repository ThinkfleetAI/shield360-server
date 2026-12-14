/**
 * @jest-environment node
 *
 * SHIELD: data retention — the API another workstream builds in-flight
 * evaluation on: content is handed to a registered tap before it is dropped,
 * and callers can ask whether a family may be stored.
 */
const mockSettings = { storeContent: false, storeToolContent: true, storeSensitiveValues: false, storeFreeText: false, storeActions: false, maskPii: true };
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async (tenantId: string) => ({ tenantId, organisationId: "org-1", settings: mockSettings, contentCapture: "full" })),
}));

import { applyContentPolicy, mayStoreContent, retainForTenant } from "@/lib/platform/retention/apply";
import { setInFlightContentTap, type InFlightContent } from "@/lib/platform/retention/in-flight";

const request = () => ({
	resourceSpans: [{ scopeSpans: [{ spans: [{ name: "chat", attributes: [{ key: "gen_ai.prompt", value: { stringValue: "hello" } }] }] }] }],
});

afterEach(() => setInFlightContentTap(null));

it("hands content to the tap before dropping it, with the tenant and setting", async () => {
	const seen: InFlightContent[] = [];
	setInFlightContentTap((content) => {
		seen.push(content);
	});
	const req = request();
	await retainForTenant("traces", req, "cfg-1");
	expect(seen).toHaveLength(1);
	expect(seen[0]).toMatchObject({ tenantId: "cfg-1", signal: "traces", settings: mockSettings });
	expect(seen[0].items).toEqual([expect.objectContaining({ key: "gen_ai.prompt", family: "prompt", value: { stringValue: "hello" } })]);
	// …and it is still dropped.
	expect(JSON.stringify(req)).not.toContain("hello");
});

it("collects nothing when no tap is registered, and survives a tap that fails", async () => {
	const req = request();
	applyContentPolicy("traces", req, { tenantId: "cfg-1", organisationId: null, settings: mockSettings, contentCapture: "full" });
	expect(JSON.stringify(req)).not.toContain("hello");
	setInFlightContentTap(() => {
		throw new Error("evaluator down");
	});
	await expect(retainForTenant("traces", request(), "cfg-1")).resolves.toMatchObject({ removed: 1 });
	setInFlightContentTap(async () => Promise.reject(new Error("later")));
	await expect(retainForTenant("traces", request(), "cfg-1")).resolves.toMatchObject({ removed: 1 });
});

it("answers whether a family may be stored", async () => {
	expect(await mayStoreContent("cfg-1", "prompt")).toBe(false);
	expect(await mayStoreContent("cfg-1", "tool")).toBe(true);
	expect(await mayStoreContent("cfg-1", "sensitive_values")).toBe(false);
	expect(await mayStoreContent("cfg-1", "free_text")).toBe(false);
});
