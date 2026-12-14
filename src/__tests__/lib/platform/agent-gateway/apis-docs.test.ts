/**
 * @jest-environment node
 */

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));
jest.mock("@/lib/platform/connectors/datasource/http/safe-fetch", () => ({
	assertPublicUrl: jest.fn().mockResolvedValue(undefined),
}));

import { buildRequest, parseSpec, toolsFromSpec } from "@/lib/platform/agent-gateway/openapi";
import { redactSensitive } from "@/lib/platform/agent-gateway/documents/redact";
import { extractText } from "@/lib/platform/agent-gateway/documents/extract";
import { gatewayFetch } from "@/lib/platform/agent-gateway/http";

const SPEC = `
openapi: 3.0.3
servers: [{ url: https://api.example.com/v1 }]
paths:
  /tickets:
    get:
      operationId: listTickets
      summary: List tickets
      parameters:
        - { name: status, in: query, schema: { type: string } }
    post:
      operationId: createTicket
      summary: Open a ticket
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: '#/components/schemas/NewTicket' }
  /tickets/{id}:
    parameters:
      - { name: id, in: path, required: true, schema: { type: string } }
    delete:
      summary: Delete a ticket
components:
  schemas:
    NewTicket:
      type: object
      required: [title]
      properties:
        title: { type: string }
        parent: { $ref: '#/components/schemas/NewTicket' }
`;

describe("OpenAPI → tools", () => {
	it("makes one tool per operation, resolving references without looping", () => {
		const tools = toolsFromSpec(parseSpec(SPEC));
		expect(tools.map((t) => t.name)).toEqual(["listTickets", "createTicket", "delete_tickets_id"]);
		const create = tools.find((t) => t.name === "createTicket")!;
		expect(create.inputSchema).toMatchObject({ required: ["body"], properties: { body: { type: "object", required: ["title"] } } });
		expect(create.http).toEqual({ method: "POST", path: "/tickets", params: [], hasBody: true });
		// The path-level id parameter reaches the operation, and is required.
		const del = tools.find((t) => t.name === "delete_tickets_id")!;
		expect(del.inputSchema.required).toEqual(["id"]);
	});

	it("offers only reads when read-only", () => {
		expect(toolsFromSpec(parseSpec(SPEC), { readOnly: true }).map((t) => t.name)).toEqual(["listTickets"]);
	});

	it("refuses what it cannot use", () => {
		expect(() => parseSpec("swagger: '2.0'\npaths: {}")).toThrow(/OpenAPI 3/);
		expect(() => parseSpec("not: [valid")).toThrow();
	});

	it("encodes path values, so an argument cannot change which endpoint is called", () => {
		const del = toolsFromSpec(parseSpec(SPEC)).find((t) => t.name === "delete_tickets_id")!;
		const req = buildRequest("https://api.example.com/v1", del.http, { id: "../../admin?x=1" });
		expect(req.url).toBe("https://api.example.com/v1/tickets/..%2F..%2Fadmin%3Fx%3D1");
		expect(() => buildRequest("https://api.example.com/v1", del.http, {})).toThrow(/Missing path parameter/);
	});

	it("sends query parameters and a JSON body", () => {
		const tools = toolsFromSpec(parseSpec(SPEC));
		const list = buildRequest("https://api.example.com/v1", tools[0].http, { status: "open" });
		expect(list.url).toBe("https://api.example.com/v1/tickets?status=open");
		const create = buildRequest("https://api.example.com/v1", tools[1].http, { body: { title: "x" } });
		expect(create).toMatchObject({ body: '{"title":"x"}', headers: { "Content-Type": "application/json" } });
	});
});

describe("documents", () => {
	it("redacts card numbers and keys, leaving the rest readable", async () => {
		const text = "Customer card 4111 1111 1111 1111 on file. Key AKIAIOSFODNN7EXAMPLE rotated. Refunds within 30 days.";
		const out = await redactSensitive(text, "doc-1");
		expect(out.text).not.toContain("4111 1111 1111 1111");
		expect(out.text).toContain("Refunds within 30 days.");
		expect(out.count).toBeGreaterThanOrEqual(1);
	});

	it("reads text and HTML, and refuses binary formats by name", async () => {
		await expect(extractText({ id: "1", name: "a.md", mimeType: "text/markdown", data: Buffer.from("# Hi") })).resolves.toBe("# Hi");
		await expect(
			extractText({ id: "2", name: "p.html", mimeType: "text/html", data: Buffer.from("<p>One</p><script>x()</script><p>Two</p>") })
		).resolves.toMatch(/One\s+Two/);
		await expect(extractText({ id: "3", name: "a.zip", mimeType: "application/zip", data: Buffer.from("PK") })).rejects.toThrow(/cannot be read as text/);
	});
});

describe("outbound HTTP", () => {
	const realFetch = global.fetch;
	afterEach(() => {
		global.fetch = realFetch;
	});

	it("drops the credential when a redirect leaves the origin", async () => {
		const seen: { url: string; auth: string | null }[] = [];
		global.fetch = jest.fn(async (url: string, init: RequestInit) => {
			seen.push({ url, auth: new Headers(init.headers).get("authorization") });
			// Plain objects: the test setup replaces the global Response.
			const headers = (values: Record<string, string>) => ({ get: (k: string) => values[k.toLowerCase()] ?? null });
			if (url.startsWith("https://graph.example")) {
				return { status: 302, headers: headers({ location: "https://download.example/file?sig=abc" }), body: null };
			}
			const bytes = new TextEncoder().encode("file bytes");
			let done = false;
			return {
				status: 200,
				headers: headers({}),
				body: { getReader: () => ({ read: async () => (done ? { done: true } : ((done = true), { done: false, value: bytes })), cancel: async () => undefined }) },
			};
		}) as unknown as typeof fetch;

		const res = await gatewayFetch("https://graph.example/content", { headers: { Authorization: "Bearer secret" } }, {});
		expect(res.body.toString()).toBe("file bytes");
		expect(seen).toEqual([
			{ url: "https://graph.example/content", auth: "Bearer secret" },
			{ url: "https://download.example/file?sig=abc", auth: null },
		]);
	});
});
