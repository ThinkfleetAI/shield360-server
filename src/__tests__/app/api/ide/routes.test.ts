/**
 * @jest-environment node
 *
 * SHIELD: the editor extension's routes: the public .vsix download and the
 * signed-in info route the Setup page's Shield360 tools tab reads.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { GET as download } from "@/app/api/ide/download/[file]/route";
import { GET as info } from "@/app/api/ide/info/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { readIdeRelease, resolveIdeFile } from "@/lib/platform/ide/dist";

class StreamResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number }) {
		return new StreamResponse(body, { ...init, headers: { "content-type": "application/json" } });
	}
	async json() {
		return this.body;
	}
	async text() {
		const chunks: Buffer[] = [];
		for await (const chunk of this.body as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
		return Buffer.concat(chunks).toString("utf8");
	}
}
const OriginalResponse = globalThis.Response;
beforeAll(() => {
	(globalThis as unknown as { Response: unknown }).Response = StreamResponse;
});
afterAll(() => {
	globalThis.Response = OriginalResponse;
});

const VSIX = "PK\u0003\u0004fake-vsix";
let dist: string;

beforeEach(() => {
	dist = mkdtempSync(join(tmpdir(), "s360-ide-"));
	process.env.SHIELD360_IDE_DIST_DIR = dist;
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(["collector:read"]) });
});
afterEach(() => {
	rmSync(dist, { recursive: true, force: true });
	delete process.env.SHIELD360_IDE_DIST_DIR;
});

function built(json: unknown = { version: "0.1.0" }) {
	writeFileSync(join(dist, "ide.json"), JSON.stringify(json));
	writeFileSync(join(dist, "shield360-ide.vsix"), VSIX);
}

describe("the editor extension release", () => {
	it("reads the version and size of a built release", () => {
		built();
		expect(readIdeRelease()).toEqual({ version: "0.1.0", size: Buffer.byteLength(VSIX) });
	});

	it("treats a malformed ide.json as no release", () => {
		built({ version: "../../etc" });
		expect(readIdeRelease()).toBeNull();
	});

	it("resolves only the one published name", () => {
		built();
		expect(resolveIdeFile("shield360-ide.vsix")).toBe(join(dist, "shield360-ide.vsix"));
		expect(resolveIdeFile("../ide.json")).toBeNull();
		expect(resolveIdeFile("ide.json")).toBeNull();
	});
});

describe("GET /api/ide/download/[file]", () => {
	it("serves the .vsix as an attachment", async () => {
		built();
		const res = (await download(new Request("http://x/api/ide/download/shield360-ide.vsix"), { params: Promise.resolve({ file: "shield360-ide.vsix" }) })) as unknown as StreamResponse;
		expect(res.status).toBe(200);
		expect(res.headers.get("content-disposition")).toBe('attachment; filename="shield360-ide.vsix"');
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(await res.text()).toBe(VSIX);
	});

	it("refuses any other name and a deployment without the package", async () => {
		built();
		const other = await download(new Request("http://x"), { params: Promise.resolve({ file: "ide.json" }) });
		expect(other.status).toBe(404);
		rmSync(join(dist, "shield360-ide.vsix"));
		const missing = await download(new Request("http://x"), { params: Promise.resolve({ file: "shield360-ide.vsix" }) });
		expect(missing.status).toBe(404);
	});
});

describe("GET /api/ide/info", () => {
	it("says where to download a built release", async () => {
		built();
		const res = await (info as unknown as (r: Request) => Promise<Response>)(new Request("http://x/api/ide/info"));
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ available: true, version: "0.1.0", download: "/api/ide/download/shield360-ide.vsix" });
	});

	it("says it is not available when the image has none", async () => {
		const res = await (info as unknown as (r: Request) => Promise<Response>)(new Request("http://x/api/ide/info"));
		expect(await res.json()).toMatchObject({ available: false, version: null, download: null });
	});

	it("requires a signed-in member", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(null);
		const res = await (info as unknown as (r: Request) => Promise<Response>)(new Request("http://x/api/ide/info"));
		expect(res.status).toBe(401);
	});
});
