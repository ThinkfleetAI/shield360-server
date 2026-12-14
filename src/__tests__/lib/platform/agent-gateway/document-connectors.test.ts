/**
 * @jest-environment node
 */

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		connectorInstance: { findMany: jest.fn() },
		agentIdentity: { findFirst: jest.fn() },
		agentGrant: { findMany: jest.fn(), upsert: jest.fn() },
		toolResource: { findMany: jest.fn(), findFirst: jest.fn() },
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/platform/agent-gateway/documents/microsoft", () => ({
	// Two drives exist; the connection names only d1.
	MicrosoftGraphProvider: class {
		async list() {
			return [{ id: "d1:root", name: "OneDrive / a@contoso.com", isFolder: true }];
		}
		async ancestors() {
			return [];
		}
		covers(scope: string, id: string) {
			return scope.split(":")[0] === id.split(":")[0];
		}
		async download(id: string) {
			return { id, name: "notes.txt", mimeType: "text/plain", data: Buffer.from("hello, card 4111 1111 1111 1111") };
		}
	},
}));

import prisma from "@/lib/prisma";
import { agentCatalog } from "@/lib/platform/agent-gateway/catalog";
import { DocumentAccessDenied, readDocument } from "@/lib/platform/agent-gateway/documents";
import type { DocSource } from "@/lib/platform/agent-gateway/documents/types";
import { grant } from "@/lib/platform/agent-gateway/grants";
import { documentSources } from "@/lib/platform/connectors/documents/source";

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;

const CONNECTOR = {
	id: "documents:c1",
	type: "sharepoint",
	name: "Company Policies",
	status: "active",
	settings: JSON.stringify({ tenantId: "t", clientId: "c", redact: true }),
	secretRef: null,
	updatedAt: new Date("2026-09-18T00:00:00Z"),
};

beforeEach(() => {
	jest.clearAllMocks();
	db.databaseConfig.findUnique.mockResolvedValue({ projectId: "project-a", environment: "production" });
});

describe("document connectors and tenants", () => {
	it("looks connectors up only in the tenant's own project and environment", async () => {
		db.connectorInstance.findMany.mockResolvedValue([CONNECTOR]);
		const sources = await documentSources("tenant-a", ["documents:c1"]);
		expect(sources.map((s) => s.id)).toEqual(["documents:c1"]);
		expect(db.connectorInstance.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { projectId: "project-a", environment: "production", category: "documents", id: { in: ["documents:c1"] } },
			})
		);
	});

	it("finds nothing for a tenant with no project", async () => {
		db.databaseConfig.findUnique.mockResolvedValue({ projectId: null, environment: "production" });
		await expect(documentSources("tenant-a", ["documents:c1"])).resolves.toEqual([]);
		expect(db.connectorInstance.findMany).not.toHaveBeenCalled();
	});

	it("cannot grant a connector of another project", async () => {
		db.agentIdentity.findFirst.mockResolvedValue({ id: "ag1" });
		db.connectorInstance.findMany.mockResolvedValue([]); // not in project-a
		await expect(grant("tenant-a", "u1", "ag1", { resourceKind: "documents", resourceId: "documents:other" })).rejects.toThrow(
			/does not exist here/
		);
		expect(db.agentGrant.upsert).not.toHaveBeenCalled();
	});

	it("keeps only the labels of granted folders", async () => {
		db.agentIdentity.findFirst.mockResolvedValue({ id: "ag1" });
		db.connectorInstance.findMany.mockResolvedValue([CONNECTOR]);
		db.agentGrant.upsert.mockImplementation(async ({ create }) => ({ id: "g1", createdAt: new Date(), ...create }));
		const saved = await grant("tenant-a", "u1", "ag1", {
			resourceKind: "documents",
			resourceId: "documents:c1",
			scopes: ["d1:f1"],
			scopeLabels: { "d1:f1": "Policies", "d1:f2": "Finance" },
		});
		expect(saved.scopeLabels).toEqual({ "d1:f1": "Policies" });
	});

	it("offers a granted source's document tools, carrying the grant's folders", async () => {
		db.agentGrant.findMany.mockResolvedValue([{ resourceKind: "documents", resourceId: "documents:c1", tools: [], scopes: ["d1:f1"] }]);
		db.connectorInstance.findMany.mockResolvedValue([CONNECTOR]);
		const tools = await agentCatalog("tenant-a", "ag1");
		expect(tools.map((t) => t.name)).toEqual(["company_policies.search", "company_policies.list_folder", "company_policies.read"]);
		expect(tools[2].source).toEqual({ kind: "docs", resourceId: "documents:c1", action: "read", scopes: ["d1:f1"] });
	});
});

describe("OneDrive connections", () => {
	const onedrive: DocSource = {
		id: "documents:od",
		tenantId: "tenant-a",
		kind: "onedrive",
		name: "OneDrive",
		settings: { oneDriveUsers: "a@contoso.com", redact: false },
		credentials: async () => ({ tenantId: "t", clientId: "c", clientSecret: "s" }),
	};

	it("reach only the named users' drives, even with no folder limit", async () => {
		await expect(readDocument(onedrive, [], "d1:item")).resolves.toMatchObject({ text: "hello, card 4111 1111 1111 1111" });
		await expect(readDocument(onedrive, [], "d2:item")).rejects.toBeInstanceOf(DocumentAccessDenied);
	});
});

describe("the redaction switch", () => {
	const source = (redact: boolean, version: number): DocSource => ({
		id: "documents:sw",
		tenantId: "tenant-a",
		kind: "sharepoint",
		name: "SharePoint",
		version,
		settings: { redact },
		credentials: async () => ({ tenantId: "t", clientId: "c", clientSecret: "s" }),
	});

	it("redacts by default, reads as-is when switched off, and never serves text cached the other way", async () => {
		const on = await readDocument(source(true, 1), null, "d1:file");
		expect(on.text).toBe("hello, card [REDACTED payment_card]");
		expect(on.redactions).toBe(1);
		// Saving the connector changes its version; the cached redacted text is not reused.
		const off = await readDocument(source(false, 2), null, "d1:file");
		expect(off.text).toContain("4111 1111 1111 1111");
		expect(off.redactions).toBe(0);
		const onAgain = await readDocument(source(true, 3), null, "d1:file");
		expect(onAgain.text).not.toContain("4111");
	});

	it("treats a missing setting as on", async () => {
		const unset = { ...source(true, 4), settings: {} };
		expect((await readDocument(unset, null, "d1:file2")).text).not.toContain("4111");
	});
});
