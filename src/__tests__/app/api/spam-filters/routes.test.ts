// SHIELD: spam filters — reading and previewing need observability.read;
// adding, changing and removing need spam_filters.manage (administrators)
// and are audited and refused in the demo; malformed bodies, invalid rules
// and invalid ids are answered 400 before the store; another environment's
// rule is answered 404.

jest.mock("@/lib/platform/spam-filters/store", () => {
	class SpamFilterError extends Error {
		constructor(message: string, readonly status: number) {
			super(message);
		}
	}
	return { SpamFilterError, listSpamFilters: jest.fn(), createSpamFilter: jest.fn(), updateSpamFilter: jest.fn(), deleteSpamFilter: jest.fn() };
});
jest.mock("@/lib/platform/spam-filters/preview", () => ({ previewSpamFilter: jest.fn(), spamFilterSuggestions: jest.fn() }));
jest.mock("@/lib/platform/saved-views/scope", () => {
	class SavedViewError extends Error {
		constructor(message: string, readonly status: number) {
			super(message);
		}
	}
	return {
		SavedViewError,
		readSavedViewJson: async (r: Request) => {
			try {
				const b = JSON.parse(await r.text());
				return b && typeof b === "object" && !Array.isArray(b) ? b : null;
			} catch {
				return null;
			}
		},
		withSavedViewScope: async (_r: Request, work: (s: unknown) => Promise<unknown>, status = 200) => {
			try {
				const data = await work({ userId: "u1", databaseConfigId: "db1", organisationId: "o1", projectId: "p1" });
				return { status, json: async () => ({ data }) };
			} catch (err) {
				return { status: (err as { status: number }).status, json: async () => ({ err: (err as Error).message }) };
			}
		},
	};
});
jest.mock("@/lib/access/route-access", () => {
	const wrapped: unknown[] = [];
	return { __wrapped: wrapped, withRouteAccess: (access: unknown, handler: unknown) => (wrapped.push(access), handler) };
});
jest.mock("@/lib/audit/route", () => {
	const audited: unknown[] = [];
	return { __audited: audited, withAudit: (handler: unknown) => (audited.push(handler), handler) };
});
jest.mock("@/lib/demo/read-only", () => {
	const guarded: unknown[] = [];
	return { __guarded: guarded, withDemoReadOnly: (handler: unknown) => (guarded.push(handler), handler) };
});

import * as list from "@/app/api/spam-filters/route";
import * as one from "@/app/api/spam-filters/[id]/route";
import * as preview from "@/app/api/spam-filters/preview/route";
import * as suggestions from "@/app/api/spam-filters/suggestions/route";
import * as routeAccess from "@/lib/access/route-access";
import * as audit from "@/lib/audit/route";
import * as demo from "@/lib/demo/read-only";
import * as store from "@/lib/platform/spam-filters/store";
import * as previews from "@/lib/platform/spam-filters/preview";
import { PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";

const mockStore = store as unknown as Record<string, jest.Mock>;
const mockPreview = previews as unknown as Record<string, jest.Mock>;

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }),
};
const req = (body?: string, method = "POST") => new Request("http://x/api/spam-filters", { method, body });
const valid = { name: "Health checks", signal: "spans", action: "drop", conditions: [{ field: "http.route", op: "equals", value: "/healthz" }] };
const ctx = (id: string) => ({ params: { id } });

beforeEach(() => jest.clearAllMocks());

it("reads with observability.read and changes with spam_filters.manage, audited and demo read-only", () => {
	expect((routeAccess as unknown as { __wrapped: unknown[] }).__wrapped).toEqual([
		"observability.read",
		"spam_filters.manage",
		"spam_filters.manage",
		"spam_filters.manage",
		"observability.read",
		"observability.read",
	]);
	expect((audit as unknown as { __audited: unknown[] }).__audited).toHaveLength(3);
	expect((demo as unknown as { __guarded: unknown[] }).__guarded).toHaveLength(3);
});

it("gives spam_filters.manage to owners and administrators only", () => {
	expect(PERMISSIONS.find((p) => p.key === "spam_filters.manage")).toBeTruthy();
	const holders = SYSTEM_ROLES.filter((r) => r.permissions.includes("*") || r.permissions.includes("spam_filters.manage")).map((r) => r.key);
	expect(holders.sort()).toEqual(["admin", "owner"]);
});

it("answers malformed JSON and invalid rules with 400 before the store", async () => {
	expect((await (list.POST as any)(req("{nope"))).status).toBe(400);
	expect((await (list.POST as any)(req(JSON.stringify([valid])))).status).toBe(400);
	expect((await (list.POST as any)(req(JSON.stringify({ ...valid, conditions: [] })))).status).toBe(400);
	expect((await (list.POST as any)(req(JSON.stringify({ ...valid, conditions: [{ field: "http.route", op: "raw_sql", value: "1" }] })))).status).toBe(400);
	expect((await (one.PUT as any)(req("{nope", "PUT"), ctx("rule00001"))).status).toBe(400);
	expect((await (preview.POST as any)(req("{nope"))).status).toBe(400);
	expect(mockStore.createSpamFilter).not.toHaveBeenCalled();
	expect(mockStore.updateSpamFilter).not.toHaveBeenCalled();
	expect(mockPreview.previewSpamFilter).not.toHaveBeenCalled();
});

it("validates ids before any change", async () => {
	for (const id of ["../x", "", "A".repeat(60), "rule 1"]) {
		expect((await (one.PUT as any)(req(JSON.stringify(valid), "PUT"), ctx(id))).status).toBe(400);
		expect((await (one.DELETE as any)(req(undefined, "DELETE"), ctx(id))).status).toBe(400);
	}
	expect(mockStore.updateSpamFilter).not.toHaveBeenCalled();
	expect(mockStore.deleteSpamFilter).not.toHaveBeenCalled();
});

it("creates in the session's environment, in monitor-only mode unless told otherwise", async () => {
	mockStore.createSpamFilter.mockResolvedValueOnce({ id: "rule00001" });
	const res = await (list.POST as any)(req(JSON.stringify({ ...valid, databaseConfigId: "someone-elses" })));
	expect(res.status).toBe(201);
	const [scope, rule] = mockStore.createSpamFilter.mock.calls[0];
	expect(scope.databaseConfigId).toBe("db1");
	expect(rule.mode).toBe("monitor");
	expect(rule).not.toHaveProperty("databaseConfigId");
});

it("answers 409 past the rule cap", async () => {
	mockStore.createSpamFilter.mockRejectedValueOnce(new (store as any).SpamFilterError("too many", 409));
	expect((await (list.POST as any)(req(JSON.stringify(valid)))).status).toBe(409);
});

it("answers 404 for a rule that is not the caller's environment's", async () => {
	mockStore.updateSpamFilter.mockResolvedValueOnce(false);
	expect((await (one.PUT as any)(req(JSON.stringify(valid), "PUT"), ctx("rule00001"))).status).toBe(404);
	expect(mockStore.updateSpamFilter.mock.calls[0][0].databaseConfigId).toBe("db1");
	mockStore.deleteSpamFilter.mockResolvedValueOnce(false);
	expect((await (one.DELETE as any)(req(undefined, "DELETE"), ctx("rule00001"))).status).toBe(404);
});

it("previews and suggests for the session's environment only", async () => {
	mockPreview.previewSpamFilter.mockResolvedValueOnce({ matched: 1 });
	expect((await (preview.POST as any)(req(JSON.stringify(valid)))).status).toBe(200);
	expect(mockPreview.previewSpamFilter.mock.calls[0][0]).toBe("db1");
	mockPreview.spamFilterSuggestions.mockResolvedValueOnce([]);
	expect((await (suggestions.GET as any)(req(undefined, "GET"))).status).toBe(200);
	expect(mockPreview.spamFilterSuggestions.mock.calls[0][0]).toBe("db1");
	mockStore.listSpamFilters.mockResolvedValueOnce({ rules: [] });
	await (list.GET as any)(req(undefined, "GET"));
	expect(mockStore.listSpamFilters).toHaveBeenCalledWith("db1");
});
