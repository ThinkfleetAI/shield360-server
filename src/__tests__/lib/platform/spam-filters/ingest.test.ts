// SHIELD: spam filters — the ingest step never throws and counts what it did.

jest.mock("@/lib/platform/spam-filters/store", () => ({ spamFiltersFor: jest.fn(), recordSpamFilterCounts: jest.fn() }));

import { applySpamFilters } from "@/lib/platform/spam-filters/ingest";
import { compileSpamFilters } from "@/lib/platform/spam-filters/engine";
import * as store from "@/lib/platform/spam-filters/store";

const mock = store as unknown as Record<string, jest.Mock>;
const request = () => ({
	resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ spans: [{ traceId: "1".repeat(32), name: "GET /healthz", attributes: [{ key: "http.route", value: { stringValue: "/healthz" } }] }] }] }],
});

it("leaves the request alone when the environment has no rules", async () => {
	mock.spamFiltersFor.mockResolvedValueOnce(null);
	const req = request();
	await applySpamFilters("db1", "traces", req);
	expect(req.resourceSpans[0].scopeSpans[0].spans).toHaveLength(1);
	expect(mock.recordSpamFilterCounts).not.toHaveBeenCalled();
});

it("drops what the environment's rules say and records the counts against that environment", async () => {
	mock.spamFiltersFor.mockResolvedValueOnce(
		compileSpamFilters([{ id: "rule00001", position: 0, name: "h", signal: "spans", conditions: [{ field: "http.route", op: "equals", value: "/healthz" }], action: "drop", keepErrors: true, mode: "enforce", enabled: true }])
	);
	const req = request();
	await applySpamFilters("db1", "traces", req);
	expect(mock.spamFiltersFor).toHaveBeenLastCalledWith("db1");
	expect(req.resourceSpans[0].scopeSpans[0].spans).toHaveLength(0);
	expect(mock.recordSpamFilterCounts.mock.calls[0][0]).toBe("db1");
});

it("never throws on a request it cannot read", async () => {
	mock.spamFiltersFor.mockResolvedValueOnce(compileSpamFilters([{ id: "rule00001", position: 0, name: "h", signal: "spans", conditions: [{ field: "span.name", op: "exists" }], action: "drop", keepErrors: true, mode: "enforce", enabled: true }]));
	await expect(applySpamFilters("db1", "traces", { resourceSpans: [{ scopeSpans: [{ spans: [null, 5, "x"] }] }] })).resolves.toBeUndefined();
});
