/**
 * @jest-environment node
 *
 * SHIELD: developer standards — keeping a repository's posture on its
 * scanner connector, and reading it back for one project and environment
 * only. A failed read is kept as a failure; nothing kept holds the token.
 */
const mockDb = { connectorInstance: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() } };
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));

import { listRepoPostures, postureDue, readPostureEntry, refreshRepoPosture } from "@/lib/platform/ai-code/repo-posture-store";
import { GitHubClient } from "@/lib/platform/ai-code/github";

const NOW = new Date("2026-10-01T00:00:00.000Z");
const TOKEN = "test-token-value";

function response(status: number, body: unknown = null): Response {
	return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body } as unknown as Response;
}

beforeEach(() => {
	jest.clearAllMocks();
	mockDb.connectorInstance.update.mockResolvedValue({});
});

describe("listRepoPostures", () => {
	it("reads only the scanner connectors of the given project and environment, GitHub ones, once per repository", async () => {
		mockDb.connectorInstance.findMany.mockResolvedValue([
			{ id: "c1", settings: JSON.stringify({ target: "https://github.com/Acme/App" }), metadata: JSON.stringify({ repoPosture: { at: NOW.toISOString(), ok: false, message: "GitHub rejected the token." } }) },
			{ id: "c2", settings: JSON.stringify({ target: "https://github.com/acme/app/tree/dev" }), metadata: "{}" },
			{ id: "c3", settings: JSON.stringify({ target: "https://gitlab.com/acme/app" }), metadata: "{}" },
			{ id: "c4", settings: "not json", metadata: "{}" },
			{ id: "c5", settings: JSON.stringify({ target: "https://github.com/acme/api" }), metadata: "{}" },
		]);
		const records = await listRepoPostures("proj_a", "production");
		expect(mockDb.connectorInstance.findMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: { projectId: "proj_a", environment: "production", category: "scanner", status: { not: "disabled" } } })
		);
		expect(records).toEqual([
			{ connectorId: "c1", repoKey: "github.com/acme/app", entry: { at: NOW.toISOString(), ok: false, message: "GitHub rejected the token." } },
			{ connectorId: "c5", repoKey: "github.com/acme/api", entry: null },
		]);
	});
});

describe("refreshRepoPosture", () => {
	it("keeps the read on the connector next to the walk's own state, without the token", async () => {
		mockDb.connectorInstance.findUnique.mockResolvedValue({ metadata: JSON.stringify({ aiCode: { lastWalkedAt: "x" } }) });
		const client = new GitHubClient(TOKEN, async (url: string) =>
			url.endsWith("/repos/acme/app") ? response(200, { default_branch: "main", visibility: "private" }) : response(404)
		);
		const entry = await refreshRepoPosture({ id: "c1", metadata: "{}" }, client, "acme", "app", NOW);
		expect(entry.ok).toBe(true);
		expect(entry.posture?.repoKey).toBe("github.com/acme/app");
		const written = JSON.parse(mockDb.connectorInstance.update.mock.calls[0][0].data.metadata);
		expect(mockDb.connectorInstance.update.mock.calls[0][0].where).toEqual({ id: "c1" });
		expect(written.aiCode).toEqual({ lastWalkedAt: "x" });
		expect(written.repoPosture.ok).toBe(true);
		expect(JSON.stringify(written)).not.toContain(TOKEN);
	});

	it("keeps a failed read as a failure with a fixed sentence, and never throws", async () => {
		mockDb.connectorInstance.findUnique.mockResolvedValue({ metadata: "{}" });
		const client = new GitHubClient(TOKEN, async () => response(401, { message: `bad credentials ${TOKEN}` }));
		const entry = await refreshRepoPosture({ id: "c1", metadata: "{}" }, client, "acme", "app", NOW);
		expect(entry).toEqual({ at: NOW.toISOString(), ok: false, message: "GitHub rejected the token." });
		expect(mockDb.connectorInstance.update.mock.calls[0][0].data.metadata).not.toContain(TOKEN);
	});

	it("still answers when the connector cannot be written", async () => {
		mockDb.connectorInstance.findUnique.mockRejectedValue(new Error("db down"));
		const client = new GitHubClient(TOKEN, async () => response(404));
		await expect(refreshRepoPosture({ id: "c1", metadata: "{}" }, client, "acme", "app", NOW)).resolves.toMatchObject({ ok: false });
	});
});

describe("postureDue", () => {
	it("is due when never read, or read a day or more ago", () => {
		const at = (ms: number) => JSON.stringify({ repoPosture: { at: new Date(NOW.getTime() - ms).toISOString(), ok: true } });
		expect(postureDue("{}", NOW)).toBe(true);
		expect(postureDue(at(23 * 3600_000), NOW)).toBe(false);
		expect(postureDue(at(24 * 3600_000), NOW)).toBe(true);
		expect(readPostureEntry(JSON.stringify({ repoPosture: { at: 5 } }))).toBeNull();
	});
});
