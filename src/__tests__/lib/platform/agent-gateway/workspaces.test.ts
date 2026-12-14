/**
 * @jest-environment node
 */
// SHIELD: gateway workspaces — patterns, prompt templates, tenant scoping and
// who may connect.

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		agentIdentity: { findMany: jest.fn() },
		gatewayWorkspace: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), deleteMany: jest.fn() },
	},
}));

import prisma from "@/lib/prisma";
import {
	createWorkspace,
	deleteWorkspace,
	readPrompts,
	renderPrompt,
	toolInWorkspace,
	updateWorkspace,
	workspaceForAgent,
} from "@/lib/platform/agent-gateway/workspaces";

const db = prisma as unknown as { agentIdentity: Record<string, jest.Mock>; gatewayWorkspace: Record<string, jest.Mock> };

const ROW = {
	id: "ws1",
	databaseConfigId: "tenant-a",
	slug: "triage",
	name: "Triage",
	description: "",
	instructions: "Be careful.",
	tools: ["github.*"],
	allAgents: false,
	agentIds: ["ag1"],
	prompts: [{ name: "p", description: "", template: "Hi {{who}}", arguments: [] }],
	enabled: true,
	createdAt: new Date(),
	updatedAt: new Date(),
};

beforeEach(() => {
	jest.clearAllMocks();
	db.gatewayWorkspace.create.mockImplementation(async ({ data }) => ({ ...ROW, ...data }));
	db.gatewayWorkspace.update.mockImplementation(async ({ data }) => ({ ...ROW, ...data }));
});

describe("tool patterns", () => {
	it("matches exact names, a service's tools, and everything", () => {
		expect(toolInWorkspace("github.create_issue", ["github.create_issue"])).toBe(true);
		expect(toolInWorkspace("github.create_issue", ["github.*"])).toBe(true);
		expect(toolInWorkspace("github.create_issue", ["*"])).toBe(true);
		expect(toolInWorkspace("github.create_issue", [])).toBe(false);
	});

	it("does not let one service's prefix match another's", () => {
		expect(toolInWorkspace("githubenterprise.delete_repo", ["github.*"])).toBe(false);
		expect(toolInWorkspace("github.create_issue_2", ["github.create_issue"])).toBe(false);
	});

	it("refuses malformed patterns", async () => {
		for (const bad of ["github", ".*", "git hub.*", "*.create", "github.**x y"]) {
			await expect(createWorkspace("tenant-a", "u1", { name: "W", tools: [bad] })).rejects.toThrow(/not a tool pattern/);
		}
		await expect(createWorkspace("tenant-a", "u1", { name: "W", tools: "github.*" })).rejects.toThrow(/must be a list/);
	});
});

describe("prompt templates", () => {
	it("makes every placeholder a required argument", () => {
		const [prompt] = readPrompts([{ name: "summary", template: "Summarize {{ repo }} since {{since}}", arguments: [{ name: "since", required: false }] }]);
		expect(prompt.arguments).toEqual([
			{ name: "since", description: "", required: false },
			{ name: "repo", description: "", required: true },
		]);
	});

	it("refuses bad names, duplicates and empty templates", () => {
		expect(() => readPrompts([{ name: "1bad", template: "x" }])).toThrow(/not a valid prompt name/);
		expect(() => readPrompts([{ name: "a", template: "x" }, { name: "a", template: "y" }])).toThrow(/Two prompts/);
		expect(() => readPrompts([{ name: "a", template: "  " }])).toThrow(/no text/);
		expect(() => readPrompts([{ name: "a", template: "x", arguments: [{ name: "bad-name" }] }])).toThrow(/not a valid argument name/);
	});

	it("fills in values once, never expanding a value as a template", () => {
		const [prompt] = readPrompts([{ name: "p", template: "A={{a}} B={{b}}" }]);
		expect(renderPrompt(prompt, { a: "{{b}}", b: "2" })).toBe("A={{b}} B=2");
	});

	it("refuses missing, non-text and oversized arguments", () => {
		const [prompt] = readPrompts([{ name: "p", template: "{{a}}" }]);
		expect(() => renderPrompt(prompt, {})).toThrow(/needs the argument "a"/);
		expect(() => renderPrompt(prompt, { a: { nested: true } })).toThrow(/must be text/);
		expect(() => renderPrompt(prompt, { a: "x".repeat(10_001) })).toThrow(/longer than/);
		expect(() => renderPrompt(prompt, ["x"])).toThrow(/needs the argument/);
	});
});

describe("managing workspaces", () => {
	it("refuses agents from another tenant", async () => {
		db.agentIdentity.findMany.mockResolvedValue([{ id: "ag1" }]);
		await expect(createWorkspace("tenant-a", "u1", { name: "W", agentIds: ["ag1", "other-tenant-agent"] })).rejects.toThrow(/does not exist in this project/);
		expect(db.agentIdentity.findMany).toHaveBeenCalledWith({
			where: { databaseConfigId: "tenant-a", id: { in: ["ag1", "other-tenant-agent"] } },
			select: { id: true },
		});
		expect(db.gatewayWorkspace.create).not.toHaveBeenCalled();
	});

	it("creates with a slug from the name and lets no agent in unless told", async () => {
		const created = await createWorkspace("tenant-a", "u1", { name: "Support Triage!", tools: ["github.*"] });
		expect(created.slug).toBe("support-triage");
		expect(db.gatewayWorkspace.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ databaseConfigId: "tenant-a", allAgents: false, agentIds: [], createdByUserId: "u1" }),
		});
	});

	it("reports a taken address as a conflict", async () => {
		db.gatewayWorkspace.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
		await expect(createWorkspace("tenant-a", "u1", { name: "W" })).rejects.toMatchObject({ status: 409 });
	});

	it("updates and deletes only within the tenant", async () => {
		db.gatewayWorkspace.findFirst.mockResolvedValue(null);
		await expect(updateWorkspace("tenant-a", "ws-of-b", { name: "x" })).rejects.toMatchObject({ status: 404 });
		expect(db.gatewayWorkspace.findFirst).toHaveBeenCalledWith({ where: { id: "ws-of-b", databaseConfigId: "tenant-a" } });
		db.gatewayWorkspace.deleteMany.mockResolvedValue({ count: 0 });
		await expect(deleteWorkspace("tenant-a", "ws-of-b")).resolves.toBe(false);
		expect(db.gatewayWorkspace.deleteMany).toHaveBeenCalledWith({ where: { id: "ws-of-b", databaseConfigId: "tenant-a" } });
	});
});

describe("who may connect", () => {
	it("finds an enabled workspace in the agent's tenant only", async () => {
		db.gatewayWorkspace.findFirst.mockResolvedValue(ROW);
		await expect(workspaceForAgent("tenant-a", "ag1", "triage")).resolves.toMatchObject({ id: "ws1", tools: ["github.*"] });
		expect(db.gatewayWorkspace.findFirst).toHaveBeenCalledWith({ where: { databaseConfigId: "tenant-a", slug: "triage", enabled: true } });
	});

	it("keeps out an agent the workspace does not name", async () => {
		db.gatewayWorkspace.findFirst.mockResolvedValue(ROW);
		await expect(workspaceForAgent("tenant-a", "ag2", "triage")).resolves.toBeNull();
		db.gatewayWorkspace.findFirst.mockResolvedValue({ ...ROW, allAgents: true });
		await expect(workspaceForAgent("tenant-a", "ag2", "triage")).resolves.not.toBeNull();
	});

	it("does not look up a malformed address", async () => {
		await expect(workspaceForAgent("tenant-a", "ag1", "../admin")).resolves.toBeNull();
		expect(db.gatewayWorkspace.findFirst).not.toHaveBeenCalled();
	});
});
