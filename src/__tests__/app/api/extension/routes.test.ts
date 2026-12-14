/**
 * @jest-environment node
 *
 * The browser extension's routes: the public update manifest and downloads
 * that managed browsers fetch without a session, and the signed-in info
 * route the setup screen reads.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { GET as updates } from "@/app/api/extension/updates.xml/route";
import { GET as download } from "@/app/api/extension/download/[file]/route";
import { GET as info } from "@/app/api/extension/info/route";
import { currentPrincipal } from "@/lib/rbac/permissions";

// The suite-wide polyfill (jest.response-polyfill.ts) has no headers or text
// body; these routes answer with both, so a fuller stand-in is used here.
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
		if (typeof this.body === "string") return this.body;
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

const ID = "abcdefghijklmnopabcdefghijklmnop";
const CRX_BYTES = "Cr24\u0003fake-crx";
const ZIP_BYTES = "PK\u0003\u0004fake-zip";
let root: string;
let dist: string;

function release(json: unknown, files: Record<string, string> = {}) {
	writeFileSync(join(dist, "extension.json"), JSON.stringify(json));
	for (const [name, body] of Object.entries(files)) writeFileSync(join(dist, name), body);
}
const signed = () =>
	release(
		{ id: ID, version: "0.1.123", signed: true },
		{ "shield360-extension.crx": CRX_BYTES, "shield360-extension.zip": ZIP_BYTES }
	);
const unsigned = () => release({ id: null, version: "0.1.5", signed: false }, { "shield360-extension.zip": ZIP_BYTES });

function req(path: string, headers: Record<string, string> = {}) {
	return new Request(`http://internal.local${path}`, { headers });
}

function as(permissions: string[] | null, organisationId: string | null = "org_a") {
	(currentPrincipal as jest.Mock).mockResolvedValue(
		permissions === null
			? null
			: { kind: "user", userId: "u1", organisationId: organisationId ?? undefined, roleKey: "custom", permissions: new Set(permissions) }
	);
}

const ENV_KEYS = ["SHIELD360_EXTENSION_DIST_DIR", "SHIELD360_PUBLIC_URL", "NEXTAUTH_URL", "NEXT_PUBLIC_SHIELD360_EXTENSION_ID"];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "s360-ext-route-"));
	dist = join(root, "dist");
	mkdirSync(dist);
	for (const key of ENV_KEYS) delete process.env[key];
	process.env.SHIELD360_EXTENSION_DIST_DIR = dist;
	process.env.SHIELD360_PUBLIC_URL = "https://app.shield360.ai";
	jest.spyOn(process, "cwd").mockReturnValue(join(root, "src", "client"));
	as(["*"]);
});

afterEach(() => {
	jest.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
	for (const key of ENV_KEYS) delete process.env[key];
});

describe("GET /api/extension/updates.xml", () => {
	it("points browsers at the signed .crx on the configured address, not the Host header", async () => {
		signed();
		const res = await updates(req("/api/extension/updates.xml", { host: "evil.example", "x-forwarded-host": "evil.example" }));
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toMatch(/^application\/xml/);
		const body = await res.text();
		expect(body).toBe(
			'<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">' +
				`<app appid="${ID}"><updatecheck codebase="https://app.shield360.ai/api/extension/download/shield360-extension.crx" version="0.1.123"/></app></gupdate>`
		);
		expect(body).not.toContain("evil");
	});

	it("falls back to NEXTAUTH_URL, then to the request's own origin", async () => {
		signed();
		delete process.env.SHIELD360_PUBLIC_URL;
		process.env.NEXTAUTH_URL = "https://auth.example.com/";
		expect(await (await updates(req("/api/extension/updates.xml"))).text()).toContain(
			'codebase="https://auth.example.com/api/extension/download/shield360-extension.crx"'
		);

		delete process.env.NEXTAUTH_URL;
		expect(await (await updates(req("/api/extension/updates.xml", { host: "shield.corp.example" }))).text()).toContain(
			'codebase="https://shield.corp.example/api/extension/download/shield360-extension.crx"'
		);
	});

	it("never lets a request's Host header inject markup", async () => {
		signed();
		delete process.env.SHIELD360_PUBLIC_URL;
		const body = await (await updates(req("/api/extension/updates.xml", { "x-forwarded-host": 'a.example"/><x y="' }))).text();
		expect(body).not.toContain("<x");
		expect(body).toContain('codebase="http://internal.local/api/extension/download/shield360-extension.crx"');
	});

	it("escapes the configured address", async () => {
		signed();
		process.env.SHIELD360_PUBLIC_URL = "https://app.example.com/?a=1&b=2";
		// appBaseUrl keeps only the origin, and whatever remains is escaped.
		const body = await (await updates(req("/api/extension/updates.xml"))).text();
		expect(body).toContain('codebase="https://app.example.com/api/extension/download/shield360-extension.crx"');
		expect(body).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
	});

	it("answers noupdate with 200 for an unsigned build", async () => {
		release({ id: ID, version: "0.1.5", signed: false }, { "shield360-extension.zip": ZIP_BYTES });
		const res = await updates(req("/api/extension/updates.xml"));
		expect(res.status).toBe(200);
		const body = await res.text();
		expect(body).toContain(`<app appid="${ID}"><updatecheck status="noupdate"/></app>`);
		expect(body).not.toContain("codebase");
	});

	it("answers an empty gupdate when the deployment has no extension", async () => {
		const res = await updates(req("/api/extension/updates.xml"));
		expect(res.status).toBe(200);
		expect(await res.text()).toBe(
			'<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"></gupdate>'
		);
	});
});

describe("GET /api/extension/download/[file]", () => {
	const get = (file: string) => download(req(`/api/extension/download/${file}`), { params: Promise.resolve({ file }) });

	it("serves the signed .crx", async () => {
		signed();
		const res = await get("shield360-extension.crx");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/x-chrome-extension");
		expect(res.headers.get("content-disposition")).toBe('attachment; filename="shield360-extension.crx"');
		expect(res.headers.get("cache-control")).toBe("public, max-age=300");
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(res.headers.get("content-length")).toBe(String(Buffer.byteLength(CRX_BYTES)));
		expect(await res.text()).toBe(CRX_BYTES);
	});

	it("serves the development .zip", async () => {
		unsigned();
		const res = await get("shield360-extension.zip");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/zip");
		expect(res.headers.get("content-disposition")).toBe('attachment; filename="shield360-extension.zip"');
		expect(await res.text()).toBe(ZIP_BYTES);
	});

	it("is 404 for a published name this deployment does not have", async () => {
		unsigned();
		expect((await get("shield360-extension.crx")).status).toBe(404);
		rmSync(join(dist, "extension.json"));
		expect((await get("shield360-extension.zip")).status).toBe(404);
	});

	it.each(["extension.json", "../../../etc/passwd", "..%2fextension.json", "shield360-extension.crx/../extension.json", "SHIELD360-EXTENSION.ZIP"])(
		"is 404 for %s",
		async (file) => {
			signed();
			const res = await get(file);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ err: expect.any(String) });
		}
	);
});

describe("GET /api/extension/info", () => {
	const call = async () => {
		const res = await info(req("/api/extension/info"));
		return { status: res.status, body: await res.json() };
	};

	it("requires a signed-in member of an organization", async () => {
		signed();
		as(null);
		expect((await call()).status).toBe(401);
		as(["collector.read"], null);
		expect((await call()).status).toBe(403);
	});

	it("requires collector.read", async () => {
		signed();
		as(["dashboard.read"]);
		expect((await call()).status).toBe(403);
		as(["collector.read"]);
		expect((await call()).status).toBe(200);
	});

	it("describes a signed release", async () => {
		signed();
		expect((await call()).body).toEqual({
			available: true,
			signed: true,
			id: ID,
			version: "0.1.123",
			baseUrl: "https://app.shield360.ai",
			updateUrl: "https://app.shield360.ai/api/extension/updates.xml",
			downloadCrx: "/api/extension/download/shield360-extension.crx",
			downloadZip: "/api/extension/download/shield360-extension.zip",
			storeId: null,
			storeUrl: null,
			signingProblem: null,
		});
	});

	// SHIELD: the Chrome Web Store listing, when the deployment names one.
	it("names the Web Store listing when SHIELD360_EXTENSION_STORE_ID is set, and ignores a malformed one", async () => {
		signed();
		process.env.SHIELD360_EXTENSION_STORE_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";
		try {
			expect((await call()).body).toMatchObject({
				id: ID,
				storeId: "ponmlkjihgfedcbaponmlkjihgfedcba",
				storeUrl: "https://chromewebstore.google.com/detail/ponmlkjihgfedcbaponmlkjihgfedcba",
			});
			process.env.SHIELD360_EXTENSION_STORE_ID = "not-an-id/../x";
			expect((await call()).body).toMatchObject({ storeId: null, storeUrl: null });
		} finally {
			delete process.env.SHIELD360_EXTENSION_STORE_ID;
		}
	});

	it("describes an unsigned release, with the configured ID as a fallback", async () => {
		process.env.NEXT_PUBLIC_SHIELD360_EXTENSION_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";
		unsigned();
		const { body } = await call();
		expect(body).toMatchObject({ available: true, signed: false, id: "ponmlkjihgfedcbaponmlkjihgfedcba", version: "0.1.5", signingProblem: "unsigned_build" });
		expect(body.downloadCrx).toBeUndefined();
		expect(body.downloadZip).toBe("/api/extension/download/shield360-extension.zip");
	});

	it("says when the deployment has no extension", async () => {
		const { status, body } = await call();
		expect(status).toBe(200);
		expect(body).toMatchObject({ available: false, signed: false, id: null, version: null, signingProblem: "not_bundled" });
		expect(body.downloadZip).toBeUndefined();
	});
});
