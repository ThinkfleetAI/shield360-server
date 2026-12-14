/**
 * The memmesh ownership check, end to end through the facades the Memory page
 * routes, Rex's update_memory / delete_memory tools and the copy flow call.
 * The hosted memmesh server does not scope PATCH / DELETE / feedback by
 * project, so a foreign id must be refused before any mutating request.
 */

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
	resolveSourceSecret: jest.fn().mockResolvedValue({ raw: "mm-key", credentials: { apiKey: "mm-key" } }),
	redactableSecretValues: () => ["mm-key"],
}));

const mockSafeFetch = jest.fn();
const mockListMemoryConnectors = jest.fn();
const mockGetMemoryRuntime = jest.fn();
const mockRecordMemoryPortLinks = jest.fn().mockResolvedValue(undefined);
const mockTargetAdd = jest.fn();

jest.mock("@/lib/platform/connectors/memory/crud", () => ({
	listMemoryConnectors: (...a: unknown[]) => mockListMemoryConnectors(...a),
	getMemoryRuntime: (...a: unknown[]) => mockGetMemoryRuntime(...a),
	rememberMemoryFilters: jest.fn().mockResolvedValue(undefined),
	readRememberedMemoryFilters: jest.fn().mockResolvedValue({ users: [], sessions: [], agents: [] }),
	emptyRememberedMemoryFilters: () => ({ users: [], sessions: [], agents: [] }),
	readMemoryPortLinks: jest.fn().mockResolvedValue([]),
	recordMemoryPortLinks: (...a: unknown[]) => mockRecordMemoryPortLinks(...a),
	memoryConnectorId: (id: string) => (String(id).startsWith("memory:") ? id : `memory:${id}`),
}));

import { MemmeshAdapter, memmeshAdapterFactory } from "@/lib/platform/connectors/memory/memmesh/adapter";
import { SourceResponseError } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { deleteProjectMemory, updateProjectMemory } from "@/lib/platform/connectors/memory/write";
import { submitProjectMemoryFeedback } from "@/lib/platform/connectors/memory/read";
import { copyProjectMemories } from "@/lib/platform/connectors/memory/port";
import { registerMemoryAdapterFactory } from "@/lib/platform/connectors/memory/registry";
import { MEMORY_COPY_EMPTY, MEMORY_DETAIL_NOT_FOUND } from "@/constants/messages/en";

const mmId = (seed: string) => seed.padEnd(21, "0");
const PROJECT = mmId("proj42");
const OWN = mmId("own");
const FOREIGN = mmId("foreign");

const source = { id: "memory:mm", name: "memmesh", type: "memmesh", environment: "production" };
const target = { id: "memory:dst", name: "Other", type: "fake-target", environment: "production" };

const memmesh = new MemmeshAdapter({
	type: "memmesh",
	id: source.id,
	name: source.name,
	settings: { url: "https://app.memmesh.ai", projectId: PROJECT },
	secretRef: "enc:v1:x",
	projectId: "shield-proj",
});

const OWN_ITEM = { id: OWN, projectId: PROJECT, content: "Prefers tabs", status: "confirmed" };

const mutatingCalls = () =>
	mockSafeFetch.mock.calls.filter(([url, init]) => {
		const method = (init as { method?: string }).method || "GET";
		// listFilters and list are reads; feedback is a POST.
		return method !== "GET" && !String(url).endsWith("/admin/memory/search");
	});

beforeAll(() => {
	registerMemoryAdapterFactory(memmeshAdapterFactory);
	registerMemoryAdapterFactory({
		type: "fake-target",
		create: () => {
			throw new Error("not used");
		},
		describe: () => ({
			type: "fake-target",
			displayName: "Fake",
			capabilities: { add: true, search: false, get: false, list: false, update: false, delete: false, feedback: false },
			configFields: [],
			authStyle: "none",
		}),
	});
});

beforeEach(() => {
	jest.clearAllMocks();
	mockListMemoryConnectors.mockResolvedValue([source, target]);
	mockGetMemoryRuntime.mockImplementation(async (id: string) =>
		id === target.id
			? {
					connector: target,
					adapter: {
						capabilities: () => ({ add: true }),
						add: mockTargetAdd,
					},
				}
			: { connector: source, adapter: memmesh }
	);
	// memmesh answers a foreign id with 404 on the project-scoped GET, but
	// would happily PATCH / DELETE / rate it.
	mockSafeFetch.mockImplementation(async (url: string, init: { method?: string }) => {
		const method = init.method || "GET";
		if (method === "GET" && String(url).endsWith(`/admin/memory/${FOREIGN}`)) {
			throw new SourceResponseError(404, "Entity not found");
		}
		if (method === "GET" && String(url).endsWith(`/admin/memory/${OWN}`)) return OWN_ITEM;
		if (method === "GET") return [OWN_ITEM];
		return {};
	});
});

describe("memmesh ownership through the shared memory facades", () => {
	// updateProjectMemory is what PATCH /api/memory/[id] and Rex's update_memory call.
	it("update refuses a foreign id and sends no mutating request", async () => {
		await expect(
			updateProjectMemory({ id: FOREIGN, connectorId: source.id, content: "pwned" })
		).rejects.toThrow(MEMORY_DETAIL_NOT_FOUND);
		expect(mutatingCalls()).toEqual([]);
	});

	// deleteProjectMemory is what DELETE /api/memory/[id] and Rex's delete_memory call.
	it("delete refuses a foreign id and sends no mutating request", async () => {
		await expect(deleteProjectMemory({ id: FOREIGN, connectorId: source.id })).rejects.toThrow(
			MEMORY_DETAIL_NOT_FOUND
		);
		expect(mutatingCalls()).toEqual([]);
	});

	it("feedback refuses a foreign id and sends no mutating request", async () => {
		await expect(
			submitProjectMemoryFeedback({ id: FOREIGN, connectorId: source.id, rating: "negative" })
		).rejects.toThrow(MEMORY_DETAIL_NOT_FOUND);
		expect(mutatingCalls()).toEqual([]);
	});

	it("still edits and deletes the project's own memory", async () => {
		await updateProjectMemory({ id: OWN, connectorId: source.id, content: "Prefers spaces" });
		await deleteProjectMemory({ id: OWN, connectorId: source.id });
		expect(mutatingCalls().map(([, init]) => (init as { method: string }).method)).toEqual([
			"PATCH",
			"DELETE",
		]);
	});

	it("copy never reads a foreign id: it copies only memories the project lists", async () => {
		await expect(
			copyProjectMemories({
				sourceConnectorId: source.id,
				targetConnectorId: target.id,
				memoryIds: [FOREIGN],
			})
		).rejects.toThrow(MEMORY_COPY_EMPTY);
		expect(mockSafeFetch.mock.calls.some(([url]) => String(url).includes(FOREIGN))).toBe(false);
		expect(mutatingCalls()).toEqual([]);
		expect(mockTargetAdd).not.toHaveBeenCalled();
	});
});
