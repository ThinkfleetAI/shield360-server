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
	resolveSourceSecret: jest.fn().mockResolvedValue({ raw: "k", credentials: { apiKey: "k" } }),
	redactableSecretValues: () => ["k"],
}));

const mockSafeFetch = jest.fn();

import {
	assembleContext,
	buildMemoryContext,
	clampTokenBudget,
	estimateTokens,
	rankMemories,
	trimToBudget,
} from "@/lib/platform/connectors/memory/context";
import { MemmeshAdapter, memmeshAdapterFactory, validateMemmeshConfig } from "@/lib/platform/connectors/memory/memmesh/adapter";
import { ZepAdapter, zepAdapterFactory } from "@/lib/platform/connectors/memory/zep/adapter";
import { mem0AdapterFactory } from "@/lib/platform/connectors/memory/mem0/adapter";
import { claudeAdapterFactory } from "@/lib/platform/connectors/memory/claude/adapter";
import {
	MEMORY_CONTEXT_BUDGET_MAX,
	MEMORY_CONTEXT_BUDGET_MIN,
	UnsupportedMemoryCapabilityError,
	type MemoryAdapter,
	type MemoryCapabilities,
	type MemoryRecord,
} from "@/lib/platform/connectors/memory/types";
import { MEMORY_DELIVERY_BRAIN_INVALID } from "@/constants/messages/en";
import { ensureMemoryAdaptersRegistered } from "@/lib/platform/connectors/memory/bootstrap";
import { createMemoryAdapter, listMemoryTypeDescriptors } from "@/lib/platform/connectors/memory/registry";

const BASE_CAPS: MemoryCapabilities = {
	add: false,
	search: true,
	get: false,
	list: true,
	update: false,
	delete: false,
	feedback: false,
};

function fakeAdapter(overrides: Partial<MemoryAdapter> & { caps?: Partial<MemoryCapabilities> } = {}): MemoryAdapter {
	const { caps, ...rest } = overrides;
	return {
		type: "fake",
		capabilities: () => ({ ...BASE_CAPS, ...caps }),
		healthCheck: jest.fn(),
		add: jest.fn(),
		search: jest.fn().mockResolvedValue([]),
		get: jest.fn(),
		list: jest.fn().mockResolvedValue([]),
		listFilters: jest.fn(),
		update: jest.fn(),
		delete: jest.fn(),
		feedback: jest.fn(),
		...rest,
	} as unknown as MemoryAdapter;
}

const rec = (id: string, content: string, extra: Partial<MemoryRecord> = {}): MemoryRecord => ({ id, content, ...extra });

beforeEach(() => mockSafeFetch.mockReset());

describe("budget helpers", () => {
	it("estimates about four characters a token and clamps the budget", () => {
		expect(estimateTokens("")).toBe(0);
		expect(estimateTokens("abcde")).toBe(2);
		expect(clampTokenBudget(undefined)).toBe(1200);
		expect(clampTokenBudget(5)).toBe(MEMORY_CONTEXT_BUDGET_MIN);
		expect(clampTokenBudget(1e9)).toBe(MEMORY_CONTEXT_BUDGET_MAX);
	});

	it("cuts a block at a line boundary within the budget", () => {
		const text = ["- one one one", "- two two two", "- three three"].join("\n");
		const cut = trimToBudget(text, 7);
		expect(cut.length).toBeLessThanOrEqual(28);
		expect(cut).toBe("- one one one\n- two two two");
	});

	it("ranks scored memories first, then the most recent", () => {
		const ranked = rankMemories([
			rec("old", "a", { updatedAt: "2026-01-01T00:00:00Z" }),
			rec("low", "b", { score: 0.2 }),
			rec("new", "c", { updatedAt: "2026-06-01T00:00:00Z" }),
			rec("high", "d", { score: 0.9 }),
		]);
		expect(ranked.map((r) => r.id)).toEqual(["high", "low", "new", "old"]);
	});
});

describe("assembleContext", () => {
	it("de-duplicates, skips stale and graph-only rows, and counts what did not fit", () => {
		const result = assembleContext(
			[
				rec("1", "Prefers tabs"),
				rec("2", "prefers   tabs"),
				rec("3", "Gone", { lifecycleState: "superseded" }),
				rec("4", "Edge", { graphOnly: true }),
				rec("5", "x".repeat(2000)),
			],
			MEMORY_CONTEXT_BUDGET_MIN,
			"list"
		);
		expect(result.context).toBe("- Prefers tabs");
		expect(result.memoryIds).toEqual(["1"]);
		// The 2000-character memory is cut to one 600-character line, which
		// does not fit in 100 tokens next to the first.
		expect(result.droppedForBudget).toBe(1);
		expect(result.tokensEstimate).toBeLessThanOrEqual(result.tokenBudget);
	});

	it("lets the sanitizer mask or leave out each memory", () => {
		const result = assembleContext(
			[rec("1", "keep me"), rec("2", "drop me"), rec("3", "mask me")],
			500,
			"search",
			(text) => (text === "drop me" ? null : text.replace("mask", "[M]"))
		);
		expect(result.context).toBe("- keep me\n- [M] me");
		expect(result.memoryIds).toEqual(["1", "3"]);
	});
});

describe("buildMemoryContext", () => {
	it("searches with the query and scope when there is a query", async () => {
		const adapter = fakeAdapter({ caps: { filtersByUser: true }, search: jest.fn().mockResolvedValue([rec("1", "Uses pnpm", { score: 1 })]) });
		const result = await buildMemoryContext(adapter, { query: " acme/payments ", userId: "ryan", tokenBudget: 500 });
		expect(adapter.search).toHaveBeenCalledWith(
			expect.objectContaining({ query: "acme/payments", userId: "ryan", limit: 30 })
		);
		expect(result).toMatchObject({ context: "- Uses pnpm", strategy: "search", tokenBudget: 500 });
	});

	it("lists when there is no query or the vendor cannot search", async () => {
		const adapter = fakeAdapter({ caps: { search: false, filtersByUser: true }, list: jest.fn().mockResolvedValue([rec("1", "A")]) });
		const result = await buildMemoryContext(adapter, { query: "x", userId: "ryan" });
		expect(adapter.search).not.toHaveBeenCalled();
		expect(adapter.list).toHaveBeenCalledWith(expect.objectContaining({ userId: "ryan" }));
		expect(result.strategy).toBe("list");
	});

	it("returns an empty block when the vendor can neither search nor list", async () => {
		const adapter = fakeAdapter({ caps: { search: false, list: false } });
		expect((await buildMemoryContext(adapter, {})).context).toBe("");
	});

	it("uses the vendor's own block, sanitized and held to the budget", async () => {
		const buildContext = jest.fn().mockResolvedValue({
			context: `${"line\n".repeat(400)}`,
			memoryIds: ["a", "b"],
			tokensEstimate: 9999,
			tokenBudget: 9999,
			droppedForBudget: 3,
			strategy: "native",
		});
		const adapter = fakeAdapter({ caps: { buildContext: true }, buildContext });
		const result = await buildMemoryContext(adapter, { tokenBudget: 100 }, { sanitize: (t) => t.toUpperCase() });
		expect(buildContext).toHaveBeenCalledWith(expect.objectContaining({ tokenBudget: 100 }));
		expect(result.strategy).toBe("native");
		expect(result.context.startsWith("LINE")).toBe(true);
		expect(result.context.length).toBeLessThanOrEqual(400);
		expect(result).toMatchObject({ memoryIds: ["a", "b"], droppedForBudget: 3, tokenBudget: 100 });
	});

	it("drops a vendor block the sanitizer refuses", async () => {
		const adapter = fakeAdapter({
			caps: { buildContext: true },
			buildContext: jest.fn().mockResolvedValue({ context: "bad", memoryIds: ["a"], tokensEstimate: 1, tokenBudget: 1, droppedForBudget: 0, strategy: "native" }),
		});
		const result = await buildMemoryContext(adapter, {}, { sanitize: () => null });
		expect(result).toMatchObject({ context: "", memoryIds: [], strategy: "native" });
	});

	it("falls back to search when the vendor refuses the input", async () => {
		const adapter = fakeAdapter({
			caps: { buildContext: true, filtersByUser: true },
			buildContext: jest.fn().mockRejectedValue(new UnsupportedMemoryCapabilityError("fake", "buildContext")),
			search: jest.fn().mockResolvedValue([rec("1", "Fallback")]),
		});
		const result = await buildMemoryContext(adapter, { query: "q", userId: "ryan" });
		expect(result).toMatchObject({ context: "- Fallback", strategy: "search" });
	});

	it("refuses one person's memory from a vendor that cannot filter by person", async () => {
		const adapter = fakeAdapter({ search: jest.fn().mockResolvedValue([rec("1", "Everyone's")]) });
		await expect(buildMemoryContext(adapter, { query: "q", userId: "ryan" })).rejects.toBeInstanceOf(
			UnsupportedMemoryCapabilityError
		);
		expect(adapter.search).not.toHaveBeenCalled();
		expect(adapter.list).not.toHaveBeenCalled();
	});

	it("drops records a person-filtering vendor returns for somebody else", async () => {
		const adapter = fakeAdapter({
			caps: { filtersByUser: true },
			search: jest.fn().mockResolvedValue([rec("1", "Ryan's", { userId: "ryan" }), rec("2", "Sam's", { userId: "sam" })]),
		});
		const result = await buildMemoryContext(adapter, { query: "q", userId: "ryan" });
		expect(result.context).toBe("- Ryan's");
	});

	it("shared only: skips the vendor's opaque block and leaves out anything tied to a person", async () => {
		const buildContext = jest.fn();
		const adapter = fakeAdapter({
			caps: { buildContext: true },
			buildContext,
			search: jest.fn().mockResolvedValue([rec("1", "Team uses pnpm"), rec("2", "Alice is on leave", { userId: "alice" })]),
			list: jest.fn().mockResolvedValue([rec("3", "Deploys on Tuesdays"), rec("4", "Bob's notes", { userId: "bob" })]),
		});
		const searched = await buildMemoryContext(adapter, { query: "q", sharedOnly: true });
		expect(buildContext).not.toHaveBeenCalled();
		expect(searched.context).toBe("- Team uses pnpm");
		const listed = await buildMemoryContext(adapter, { sharedOnly: true });
		expect(listed.context).toBe("- Deploys on Tuesdays");
	});

	it("passes other vendor errors through", async () => {
		const adapter = fakeAdapter({ caps: { buildContext: true }, buildContext: jest.fn().mockRejectedValue(new Error("down")) });
		await expect(buildMemoryContext(adapter, {})).rejects.toThrow("down");
	});
});

const mmId = (seed: string) => seed.padEnd(21, "0");
const PROJECT = mmId("proj42");
const BRAIN = mmId("brain1");

function memmesh() {
	return new MemmeshAdapter({
		type: "memmesh",
		id: "memory:memmesh",
		settings: { url: "https://app.memmesh.ai", projectId: PROJECT },
		secretRef: "enc:v1:x",
		name: "memmesh",
		projectId: "shield-proj",
	});
}

describe("memmesh buildContext", () => {
	it("advertises it and calls the project's /memory/context with intent, budget and brain", async () => {
		expect(memmeshAdapterFactory.describe().capabilities.buildContext).toBe(true);
		mockSafeFetch.mockResolvedValueOnce({
			context: "- Payments use idempotency keys",
			memoryIds: ["m1", 7],
			tokensEstimate: 9,
			tokenBudget: 400,
			droppedForBudget: 2,
		});
		const result = await buildMemoryContext(memmesh(), { query: "acme/payments", brainId: BRAIN, tokenBudget: 400 });
		const [url, init] = mockSafeFetch.mock.calls[0];
		expect(String(url)).toBe(`https://app.memmesh.ai/api/v1/projects/${PROJECT}/memory/context`);
		expect(init.method).toBe("POST");
		expect(JSON.parse(init.body)).toEqual({ tokenBudget: 400, limit: 30, intent: "acme/payments", brainId: BRAIN });
		expect(result).toMatchObject({
			context: "- Payments use idempotency keys",
			memoryIds: ["m1"],
			droppedForBudget: 2,
			strategy: "native",
		});
	});

	it("never uses the project-wide block for one person: it searches with the person filter instead", async () => {
		mockSafeFetch.mockResolvedValueOnce({
			data: [
				{ id: mmId("a"), content: "Ryan prefers tabs", chatIdentityId: "ryan", score: 0.9 },
				{ id: mmId("b"), content: "Sam prefers spaces", chatIdentityId: "sam", score: 0.8 },
			],
		});
		const result = await buildMemoryContext(memmesh(), { query: "acme/payments", userId: "ryan" });
		expect(String(mockSafeFetch.mock.calls[0][0])).toContain("/admin/memory/search");
		expect(result.context).toBe("- Ryan prefers tabs");
		expect(result.strategy).toBe("search");
	});

	it("shared only: never the project-wide block, and per-person memories are left out", async () => {
		mockSafeFetch.mockResolvedValueOnce({
			data: [
				{ id: mmId("a"), content: "Payments use idempotency keys", score: 0.9 },
				{ id: mmId("b"), content: "Sam prefers spaces", chatIdentityId: "sam", score: 0.8 },
			],
		});
		const result = await buildMemoryContext(memmesh(), { query: "acme/payments", sharedOnly: true, brainId: BRAIN });
		expect(mockSafeFetch).toHaveBeenCalledTimes(1);
		expect(String(mockSafeFetch.mock.calls[0][0])).toContain("/admin/memory/search");
		expect(result.context).toBe("- Payments use idempotency keys");
		await expect(memmesh().buildContext({ sharedOnly: true })).rejects.toBeInstanceOf(UnsupportedMemoryCapabilityError);
	});

	it("rejects a malformed brain id when the connector is saved", () => {
		expect(() =>
			validateMemmeshConfig({ settings: { projectId: PROJECT, sessionStartBrainId: "../x" }, hasSecret: true })
		).toThrow(MEMORY_DELIVERY_BRAIN_INVALID);
		expect(() =>
			validateMemmeshConfig({ settings: { projectId: PROJECT, sessionStartBrainId: BRAIN }, hasSecret: true })
		).not.toThrow();
	});
});

describe("Zep buildContext", () => {
	const zep = () =>
		new ZepAdapter({
			type: "zep",
			id: "memory:zep",
			settings: { url: "https://api.getzep.com" },
			secretRef: "vault-1",
			name: "zep",
			projectId: "p",
		});

	it("uses the thread's context block when given a thread", async () => {
		mockSafeFetch.mockResolvedValueOnce({ context: "FACTS: user likes Go" });
		const result = await buildMemoryContext(zep(), { sessionId: "thread-1", tokenBudget: 300 });
		expect(String(mockSafeFetch.mock.calls[0][0])).toBe("https://api.getzep.com/api/v2/threads/thread-1/context");
		expect(result).toMatchObject({ context: "FACTS: user likes Go", strategy: "native" });
	});

	it("searches the user's graph without a thread", async () => {
		mockSafeFetch.mockResolvedValueOnce({ edges: [{ uuid: "e1", fact: "Ryan works on payments" }] });
		const result = await buildMemoryContext(zep(), { query: "payments", userId: "ryan" });
		expect(String(mockSafeFetch.mock.calls[0][0])).toContain("/api/v2/graph/search");
		expect(result).toMatchObject({ context: "- Ryan works on payments", strategy: "search" });
	});
});

describe("delivery opt-in fields", () => {
	it("are on every vendor, off by default, with a brain only for memmesh", () => {
		for (const factory of [claudeAdapterFactory, mem0AdapterFactory, memmeshAdapterFactory, zepAdapterFactory]) {
			const fields = factory.describe().configFields;
			const toggle = fields.find((f) => f.key === "sessionStartDelivery");
			expect(toggle).toMatchObject({ kind: "switch", defaultValue: false, group: "settings" });
			expect(fields.find((f) => f.key === "sessionStartSubject")?.visibleWhen).toEqual({
				key: "sessionStartDelivery",
				value: true,
			});
			expect(!!fields.find((f) => f.key === "sessionStartBrainId")).toBe(factory === memmeshAdapterFactory);
		}
	});
});

describe("per-person delivery across every registered adapter", () => {
	it("each vendor either filters by person or is refused, and only filtering vendors offer the person option", async () => {
		ensureMemoryAdaptersRegistered();
		const descriptors = listMemoryTypeDescriptors({ includeInternal: true });
		expect(descriptors.map((d) => d.type)).toEqual(expect.arrayContaining(["claude", "mem0", "memmesh", "zep"]));
		for (const descriptor of descriptors) {
			const adapter = createMemoryAdapter({ type: descriptor.type, id: `memory:${descriptor.type}`, settings: { storeId: "store-1" }, name: descriptor.type });
			expect(adapter).toBeDefined();
			const filters = adapter!.capabilities().filtersByUser === true;
			expect(!!descriptor.capabilities.filtersByUser).toBe(filters);
			const subject = descriptor.configFields?.find((f) => f.key === "sessionStartSubject");
			const offersPerson = !!subject?.options?.some((o) => o.value === "person");
			expect(offersPerson).toBe(filters);
			if (!filters) {
				mockSafeFetch.mockReset();
				await expect(buildMemoryContext(adapter!, { query: "q", userId: "ryan" })).rejects.toBeInstanceOf(
					UnsupportedMemoryCapabilityError
				);
				expect(mockSafeFetch).not.toHaveBeenCalled();
			}
		}
		// Claude memory stores have no person: it must be one of the refused ones.
		expect(createMemoryAdapter({ type: "claude", id: "c", settings: {}, name: "c" })!.capabilities().filtersByUser).not.toBe(true);
	});
});
