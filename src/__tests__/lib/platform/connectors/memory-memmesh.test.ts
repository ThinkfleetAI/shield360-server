jest.mock("@/lib/platform/connectors/datasource/http/safe-fetch", () => {
	class SourceResponseError extends Error {
		readonly status: number;
		constructor(status: number, message: string) {
			super(message);
			this.status = status;
		}
	}
	return {
		SourceResponseError,
		safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
		selfHostedNetworkOptions: () => ({ allowHttp: false, allowPrivateNetwork: false }),
	};
});
jest.mock("@/lib/platform/connectors/datasource/http/secret", () => ({
	resolveSourceSecret: (...args: unknown[]) => mockResolveSecret(...args),
	redactableSecretValues: (secret: { raw?: string; credentials?: Record<string, string> }) =>
		[secret.raw, ...Object.values(secret.credentials || {})].filter(Boolean),
}));

const mockSafeFetch = jest.fn();
const mockResolveSecret = jest.fn();

import {
	MEMMESH_LIST_PAGE_MAX,
	MEMMESH_SESSION_SCAN_PAGES,
	MemmeshAdapter,
	memmeshAdapterFactory,
	normalizeMemmeshRecord,
	validateMemmeshConfig,
} from "@/lib/platform/connectors/memory/memmesh/adapter";
import { SourceResponseError } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import type { MemorySourceDescriptor } from "@/lib/platform/connectors/memory/types";
import {
	MEMORY_CONNECTOR_API_KEY_REQUIRED,
	MEMORY_CONNECTOR_MEMMESH_PROJECT_INVALID,
	MEMORY_CONNECTOR_MEMMESH_PROJECT_REQUIRED,
	MEMORY_DETAIL_NOT_FOUND,
	MEMORY_INVALID_IMPORTANCE,
	MEMORY_INVALID_STATUS,
	MEMORY_INVALID_TYPE,
} from "@/constants/messages/en";

/** memmesh ids are 21-character nanoids. */
const mmId = (seed: string) => seed.padEnd(21, "0");
const PROJECT = mmId("proj42");
const OTHER_PROJECT = mmId("proj99");
const M1 = mmId("m1");
const FOREIGN = mmId("foreign");

function adapter(
	settings: Record<string, unknown> = { projectId: PROJECT },
	secretRef: string | null = "enc:v1:x"
) {
	const descriptor: MemorySourceDescriptor = {
		type: "memmesh",
		id: "memory:memmesh",
		settings: { url: "https://app.memmesh.ai", ...settings },
		secretRef,
		name: "memmesh",
		projectId: "shield-proj",
	};
	return new MemmeshAdapter(descriptor);
}

const call = (n = 0) => {
	const [url, init] = mockSafeFetch.mock.calls[n];
	return { url: String(url), init: init as { method?: string; headers: Record<string, string>; body?: string } };
};
const methods = () => mockSafeFetch.mock.calls.map(([, init]) => (init as { method?: string }).method || "GET");

const ITEM = {
	id: M1,
	projectId: PROJECT,
	content: "Prefers tabs",
	type: "preference",
	category: "style",
	chatIdentityId: "ryan",
	chatbotId: "bot-1",
	sessionKey: "s-9",
	metadata: { source: "chat" },
	status: "confirmed",
	created: "2026-09-01T00:00:00Z",
	updated: "2026-09-02T00:00:00Z",
};

function rows(count: number, make: (i: number) => Record<string, unknown>) {
	return Array.from({ length: count }, (_, i) => make(i));
}

beforeEach(() => {
	mockSafeFetch.mockReset();
	mockResolveSecret.mockReset();
	mockResolveSecret.mockResolvedValue({ raw: "mm-key", credentials: { apiKey: "mm-key" } });
});

describe("memmesh descriptor", () => {
	it("describes a full read/write connector with a project, an API key and a status filter", () => {
		const described = memmeshAdapterFactory.describe();
		expect(described.type).toBe("memmesh");
		expect(described.capabilities).toMatchObject({ add: true, search: true, update: true, delete: true });
		const keys = described.configFields.map((field) => field.key);
		expect(keys).toEqual(expect.arrayContaining(["url", "apiKey", "projectId"]));
		expect(described.authStyle).toBe("api-key");
		expect(described.statusFilters).toEqual(["confirmed", "pending", "superseded", "rejected"]);
	});

	it("says it targets hosted memmesh, not serve-mcp", () => {
		const described = memmeshAdapterFactory.describe();
		expect(described.authHelp).toMatch(/hosted memmesh/i);
		expect(described.authHelp).toMatch(/not a self-hosted serve-mcp/i);
	});
});

describe("memmesh config validation (fix 6)", () => {
	it("requires the project id, checks its shape, and requires an API key on save", () => {
		expect(() => validateMemmeshConfig({ settings: {}, hasSecret: true })).toThrow(
			MEMORY_CONNECTOR_MEMMESH_PROJECT_REQUIRED
		);
		expect(() => validateMemmeshConfig({ settings: { projectId: "proj_42" }, hasSecret: true })).toThrow(
			MEMORY_CONNECTOR_MEMMESH_PROJECT_INVALID
		);
		expect(() => validateMemmeshConfig({ settings: { projectId: PROJECT }, hasSecret: false })).toThrow(
			MEMORY_CONNECTOR_API_KEY_REQUIRED
		);
		expect(() => validateMemmeshConfig({ settings: { projectId: PROJECT }, hasSecret: true })).not.toThrow();
		expect(memmeshAdapterFactory.validateConfig).toBe(validateMemmeshConfig);
	});

	it("fails with 'API key required' instead of sending an unauthenticated request", async () => {
		await expect(adapter({ projectId: PROJECT }, null).list({})).rejects.toThrow(
			MEMORY_CONNECTOR_API_KEY_REQUIRED
		);
		mockResolveSecret.mockResolvedValue({ raw: "", credentials: {} });
		await expect(adapter().list({})).rejects.toThrow(MEMORY_CONNECTOR_API_KEY_REQUIRED);
		expect(mockSafeFetch).not.toHaveBeenCalled();
	});

	it("refuses a malformed project id rather than calling a wrong URL", async () => {
		await expect(adapter({ projectId: "a/../b" }).list({})).rejects.toThrow(
			MEMORY_CONNECTOR_MEMMESH_PROJECT_INVALID
		);
		const health = await adapter({}).healthCheck();
		expect(health.ok).toBe(false);
		expect(mockSafeFetch).not.toHaveBeenCalled();
	});
});

describe("memmesh adapter", () => {
	it("calls the project's admin API with a Bearer key", async () => {
		mockSafeFetch.mockResolvedValue({ total: 3 });
		const health = await adapter().healthCheck();
		expect(health.ok).toBe(true);
		const { url, init } = call();
		expect(url).toBe(`https://app.memmesh.ai/api/v1/projects/${PROJECT}/admin/memory/stats`);
		expect(init.headers.Authorization).toBe("Bearer mm-key");
	});

	it("maps memmesh fields onto Shield360's", () => {
		expect(normalizeMemmeshRecord(ITEM)).toEqual({
			id: M1,
			content: "Prefers tabs",
			userId: "ryan",
			agentId: "bot-1",
			sessionId: "s-9",
			metadata: { source: "chat" },
			categories: ["preference", "style"],
			score: undefined,
			createdAt: "2026-09-01T00:00:00Z",
			updatedAt: "2026-09-02T00:00:00Z",
			lifecycleState: "confirmed",
		});
		expect(normalizeMemmeshRecord({ content: "no id" })).toBeNull();
	});

	// Fix 10: memmesh search hits carry `similarity` AND `score`, and are
	// sorted by `score` (agent-memory-item-service computeMemoryScore).
	it("reports the ranking score, falling back to similarity", () => {
		expect(normalizeMemmeshRecord({ ...ITEM, similarity: 0.9, score: 0.42 })?.score).toBe(0.42);
		expect(normalizeMemmeshRecord({ ...ITEM, similarity: 0.7 })?.score).toBe(0.7);
	});

	it("get() returns null for a memory memmesh does not show this project", async () => {
		mockSafeFetch.mockRejectedValue(new SourceResponseError(404, "not found"));
		await expect(adapter().get(M1)).resolves.toBeNull();
		await expect(adapter().get("not-an-id")).resolves.toBeNull();
		expect(mockSafeFetch).toHaveBeenCalledTimes(1);
	});
});

describe("memmesh ownership check (fix 1)", () => {
	it("updates only after confirming the memory is this project's", async () => {
		mockSafeFetch
			.mockResolvedValueOnce(ITEM)
			.mockResolvedValueOnce({ ...ITEM, content: "Prefers spaces" });
		const updated = await adapter().update(M1, { content: "Prefers spaces" });
		expect(methods()).toEqual(["GET", "PATCH"]);
		expect(call(0).url).toMatch(new RegExp(`/projects/${PROJECT}/admin/memory/${M1}$`));
		expect(JSON.parse(call(1).init.body!)).toEqual({ content: "Prefers spaces" });
		expect(updated.content).toBe("Prefers spaces");
	});

	it("deletes only after confirming ownership", async () => {
		mockSafeFetch.mockResolvedValueOnce(ITEM).mockResolvedValueOnce({});
		await adapter().delete(M1);
		expect(methods()).toEqual(["GET", "DELETE"]);
		expect(call(1).url).toMatch(new RegExp(`/admin/memory/${M1}$`));
	});

	it("sends feedback only after confirming ownership, folding very negative into negative", async () => {
		mockSafeFetch.mockResolvedValueOnce(ITEM).mockResolvedValueOnce(undefined);
		const result = await adapter().feedback(M1, { rating: "very_negative", reason: "wrong" });
		expect(methods()).toEqual(["GET", "POST"]);
		expect(call(1).url).toMatch(new RegExp(`/api/v1/projects/${PROJECT}/memory/feedback$`));
		expect(JSON.parse(call(1).init.body!)).toEqual({ memoryId: M1, rating: "negative", comment: "wrong" });
		expect(result).toEqual({ rating: "very_negative", reason: "wrong" });
	});

	it("refuses to clear a rating without calling memmesh", async () => {
		await expect(adapter().feedback(M1, { rating: null })).rejects.toThrow();
		expect(mockSafeFetch).not.toHaveBeenCalled();
	});

	// The hosted server does not scope PATCH / DELETE / feedback by project,
	// so this check is the only protection.
	describe.each([
		["update", (a: MemmeshAdapter, id: string) => a.update(id, { content: "pwned" })],
		["delete", (a: MemmeshAdapter, id: string) => a.delete(id)],
		["feedback", (a: MemmeshAdapter, id: string) => a.feedback(id, { rating: "negative" })],
	])("%s", (_name, mutate) => {
		it("refuses a foreign id that memmesh reports as missing, sending no mutating request", async () => {
			mockSafeFetch.mockRejectedValueOnce(new SourceResponseError(404, "Entity not found"));
			await expect(mutate(adapter(), FOREIGN)).rejects.toThrow(MEMORY_DETAIL_NOT_FOUND);
			expect(methods()).toEqual(["GET"]);
		});

		it("refuses a memory that belongs to another project, sending no mutating request", async () => {
			mockSafeFetch.mockResolvedValueOnce({ ...ITEM, id: FOREIGN, projectId: OTHER_PROJECT });
			await expect(mutate(adapter(), FOREIGN)).rejects.toThrow(MEMORY_DETAIL_NOT_FOUND);
			expect(methods()).toEqual(["GET"]);
		});

		it("refuses a platform-wide memory (no project), sending no mutating request", async () => {
			mockSafeFetch.mockResolvedValueOnce({ ...ITEM, projectId: null });
			await expect(mutate(adapter(), M1)).rejects.toThrow(MEMORY_DETAIL_NOT_FOUND);
			expect(methods()).toEqual(["GET"]);
		});

		it("refuses an id that is not a memmesh id without calling memmesh", async () => {
			await expect(mutate(adapter(), "../../other")).rejects.toThrow(MEMORY_DETAIL_NOT_FOUND);
			expect(mockSafeFetch).not.toHaveBeenCalled();
		});

		it("passes other read failures through rather than mutating", async () => {
			mockSafeFetch.mockRejectedValueOnce(new SourceResponseError(500, "boom"));
			await expect(mutate(adapter(), M1)).rejects.toThrow("boom");
			expect(methods()).toEqual(["GET"]);
		});
	});
});

describe("memmesh list: paging, status and pass-through (fixes 2, 8, 9)", () => {
	it("defaults to confirmed memories and sends limit, offset and the server-side filters", async () => {
		mockSafeFetch.mockResolvedValue([ITEM]);
		await adapter().list({
			userId: "ryan",
			agentId: "bot-1",
			limit: 20,
			offset: 40,
			type: "preference",
			scope: "user",
			brainId: "brain1",
		});
		const url = new URL(call().url);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			limit: "20",
			offset: "40",
			chatIdentityId: "ryan",
			chatbotId: "bot-1",
			status: "confirmed",
			type: "preference",
			scope: "user",
			brainId: "brain1",
		});
	});

	it("sends the chosen status, and memmesh's own default for a point in time", async () => {
		mockSafeFetch.mockResolvedValue([]);
		await adapter().list({ status: "pending" });
		expect(new URL(call(0).url).searchParams.get("status")).toBe("pending");
		await adapter().list({ asOf: "2026-01-01T00:00:00Z" });
		const asOf = new URL(call(1).url).searchParams;
		expect(asOf.get("asOf")).toBe("2026-01-01T00:00:00Z");
		expect(asOf.has("status")).toBe(false);
	});

	it("rejects filter values memmesh would not accept, without calling it", async () => {
		await expect(adapter().list({ status: "archived" as never })).rejects.toThrow(MEMORY_INVALID_STATUS);
		await expect(adapter().list({ type: "gossip" })).rejects.toThrow(MEMORY_INVALID_TYPE);
		await expect(adapter().list({ asOf: "yesterday-ish" })).rejects.toThrow();
		expect(mockSafeFetch).not.toHaveBeenCalled();
	});

	it("caps a page at 500 and says where the next page starts", async () => {
		mockSafeFetch.mockResolvedValue(rows(MEMMESH_LIST_PAGE_MAX, (i) => ({ ...ITEM, id: mmId(`r${i}`) })));
		const page = await adapter().listPage({ limit: 5000, offset: 500 });
		expect(new URL(call().url).searchParams.get("limit")).toBe("500");
		expect(page.nextOffset).toBe(1000);
		mockSafeFetch.mockResolvedValue([ITEM]);
		expect((await adapter().listPage({ limit: 50 })).nextOffset).toBeUndefined();
	});
});

describe("memmesh session filter (fix 3)", () => {
	it("pages through until it has the requested number of matches, and resumes after the last row read", async () => {
		const page1 = rows(MEMMESH_LIST_PAGE_MAX, (i) => ({
			...ITEM,
			id: mmId(`a${i}`),
			sessionKey: i % 100 === 0 ? "s-9" : "other",
		}));
		const page2 = rows(MEMMESH_LIST_PAGE_MAX, (i) => ({
			...ITEM,
			id: mmId(`b${i}`),
			sessionKey: i < 3 ? "s-9" : "other",
		}));
		mockSafeFetch.mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);
		const page = await adapter().listPage({ sessionId: "s-9", limit: 7 });
		expect(page.records).toHaveLength(7);
		expect(page.records.every((r) => r.sessionId === "s-9")).toBe(true);
		expect(mockSafeFetch).toHaveBeenCalledTimes(2);
		expect(new URL(call(0).url).searchParams.get("offset")).toBeNull();
		expect(new URL(call(1).url).searchParams.get("offset")).toBe("500");
		// 5 matches on page 1, then rows 0-1 of page 2: resume at row 502.
		expect(page.nextOffset).toBe(502);
		expect(page.partial).toBeUndefined();
	});

	it("stops at the end of the data without claiming more", async () => {
		mockSafeFetch.mockResolvedValueOnce([ITEM, { ...ITEM, id: mmId("m2"), sessionKey: "other" }]);
		const page = await adapter().listPage({ sessionId: "s-9", limit: 50 });
		expect(page.records.map((r) => r.id)).toEqual([M1]);
		expect(page.nextOffset).toBeUndefined();
		expect(page.partial).toBeUndefined();
	});

	it("gives up after the scan budget and reports a partial result", async () => {
		mockSafeFetch.mockImplementation(async () =>
			rows(MEMMESH_LIST_PAGE_MAX, (i) => ({ ...ITEM, id: mmId(`x${i}`), sessionKey: "other" }))
		);
		const page = await adapter().listPage({ sessionId: "s-9", limit: 10 });
		expect(mockSafeFetch).toHaveBeenCalledTimes(MEMMESH_SESSION_SCAN_PAGES);
		expect(page.records).toEqual([]);
		expect(page.partial).toBe(true);
		expect(page.nextOffset).toBe(MEMMESH_SESSION_SCAN_PAGES * MEMMESH_LIST_PAGE_MAX);
	});
});

describe("memmesh search (fixes 3, 4, 8, 9)", () => {
	it("searches semantically with the session as memmesh's sessionKey array and confirmed status", async () => {
		mockSafeFetch.mockResolvedValue([
			{ ...ITEM, similarity: 0.9, score: 0.8 },
			{ ...ITEM, id: mmId("m3"), similarity: 0.9, score: 0.2 },
		]);
		const hits = await adapter().search({
			query: "tabs",
			sessionId: "s-9",
			threshold: 0.5,
			scope: "user",
			brainId: "brain1",
		});
		const { url, init } = call();
		expect(url).toMatch(/\/admin\/memory\/search$/);
		expect(JSON.parse(init.body!)).toEqual({
			query: "tabs",
			limit: 10,
			status: "confirmed",
			scope: "user",
			brainId: "brain1",
			sessionKey: ["s-9"],
		});
		expect(hits.map((h) => h.id)).toEqual([M1]);
	});

	it("allows up to memmesh's maximum of 1000 hits", async () => {
		mockSafeFetch.mockResolvedValue([]);
		await adapter().search({ query: "tabs", limit: 5000 });
		expect(JSON.parse(call().init.body!).limit).toBe(1000);
	});

	it("drops memmesh's synthetic coverage row", async () => {
		mockSafeFetch.mockResolvedValue([ITEM, { id: "coverage-abc", content: "Coverage: …", source: "coverage" }]);
		const hits = await adapter().search({ query: "tabs" });
		expect(hits.map((h) => h.id)).toEqual([M1]);
	});

	// memmesh's search route does not pass chatIdentityId/chatbotId through, so
	// a person-scoped search must not return other people's memories.
	it("narrows a person's search semantically, fetching more pages to fill the limit", async () => {
		const other = (i: number) => ({ ...ITEM, id: mmId(`o${i}`), chatIdentityId: "someone-else", score: 0.9 });
		mockSafeFetch
			.mockResolvedValueOnce([...rows(99, other), { ...ITEM, id: mmId("r1"), score: 0.9 }])
			.mockResolvedValueOnce([{ ...ITEM, id: mmId("r2"), score: 0.8 }, ...rows(10, other)]);
		const hits = await adapter().search({ query: "TABS", userId: "ryan", limit: 2 });
		expect(call(0).url).toMatch(/\/admin\/memory\/search$/);
		const first = JSON.parse(call(0).init.body!);
		expect(first).not.toHaveProperty("chatIdentityId");
		expect(first.limit).toBe(100);
		expect(JSON.parse(call(1).init.body!).offset).toBe(100);
		expect(hits.map((h) => h.id)).toEqual([mmId("r1"), mmId("r2")]);
		expect(hits.every((h) => h.userId === "ryan")).toBe(true);
	});

	it("stops fetching once hits fall below the threshold", async () => {
		mockSafeFetch.mockResolvedValueOnce([
			...rows(99, (i) => ({ ...ITEM, id: mmId(`o${i}`), chatbotId: "bot-2", score: 0.9 })),
			{ ...ITEM, score: 0.1 },
		]);
		const hits = await adapter().search({ query: "tabs", agentId: "bot-1", threshold: 0.5, limit: 3 });
		expect(hits).toEqual([]);
		expect(mockSafeFetch).toHaveBeenCalledTimes(1);
	});
});

describe("memmesh add (fix 5)", () => {
	it("lets memmesh infer the type, at the narrowest scope the write names", async () => {
		mockSafeFetch.mockResolvedValue(ITEM);
		await adapter().add({ content: " Prefers tabs ", userId: "ryan" });
		const { init } = call();
		expect(init.method).toBe("POST");
		expect(JSON.parse(init.body!)).toEqual({
			content: "Prefers tabs",
			scope: "user",
			chatIdentityId: "ryan",
		});
	});

	it("passes a caller's type and importance through", async () => {
		mockSafeFetch.mockResolvedValue(ITEM);
		await adapter().add({ content: "Never deploy on Friday", type: "rule", importance: 9 });
		expect(JSON.parse(call().init.body!)).toEqual({
			content: "Never deploy on Friday",
			type: "rule",
			importance: 9,
			scope: "project",
		});
	});

	it("rejects a type or importance memmesh would not accept", async () => {
		await expect(adapter().add({ content: "x", type: "gossip" })).rejects.toThrow(MEMORY_INVALID_TYPE);
		await expect(adapter().add({ content: "x", importance: 11 })).rejects.toThrow(MEMORY_INVALID_IMPORTANCE);
		expect(mockSafeFetch).not.toHaveBeenCalled();
	});
});

describe("memmesh listFilters (fix 7)", () => {
	it("fills users from /insights and users, sessions and chatbots from a sample", async () => {
		mockSafeFetch.mockImplementation(async (url: string) => {
			if (String(url).endsWith("/admin/memory/insights")) {
				return {
					totalSubjects: 3,
					recentlyActive: { count: 1, subjects: [{ kind: "contact", externalId: "ada" }] },
					goingQuiet: { count: 1, subjects: [{ kind: "system", externalId: "project" }] },
					highImportance: { subjects: [{ kind: "agent", externalId: "bot-7" }, { kind: "contact", externalId: "ada" }] },
				};
			}
			return [ITEM];
		});
		const filters = await adapter().listFilters();
		const urls = mockSafeFetch.mock.calls.map(([url]) => String(url));
		expect(urls.some((url) => url.endsWith(`/projects/${PROJECT}/admin/memory/insights`))).toBe(true);
		expect(filters.users.map((u) => u.id)).toEqual(["ada", "ryan"]);
		expect(filters.agents.map((a) => a.id)).toEqual(["bot-7", "bot-1"]);
		expect(filters.sessions).toEqual([{ id: "s-9", label: "s-9", userId: "ryan" }]);
	});

	it("returns what it has when one source fails", async () => {
		mockSafeFetch.mockImplementation(async (url: string) => {
			if (String(url).endsWith("/insights")) throw new SourceResponseError(500, "boom");
			return [ITEM];
		});
		const filters = await adapter().listFilters();
		expect(filters.users.map((u) => u.id)).toEqual(["ryan"]);
	});
});
