/**
 * @jest-environment node
 */

// SHIELD: agent request signing — signer hosts (<name>.<signer domain>) serve
// only GET/HEAD of the key directory, rewritten to the directory route with
// sessions, API keys and the app's own headers removed; everything else there
// is a 404 that never reaches the SaaS chain. Every other host 404s the
// directory route. With no signer domain configured, nothing changes.

jest.mock("next/server", () => {
	class MockResponse {
		status: number;
		kind = "response";
		constructor(_body: unknown, init?: { status?: number }) {
			this.status = init?.status ?? 200;
		}
		static rewrite(url: URL, init: { request: { headers: Headers } }) {
			return { kind: "rewrite", status: 200, url: String(url), headers: init.request.headers };
		}
	}
	return { NextResponse: MockResponse };
});

import checkAgentSignerHost from "@/middleware/check-agent-signer-host";
import { signerAddress, signerDomain, signerNameFromHost } from "@/lib/platform/agent-signing/types";

const DOMAIN = "agents.shield360.test";
const DIRECTORY = "/.well-known/http-message-signatures-directory";
const saved = process.env.SHIELD360_AGENT_SIGNER_DOMAIN;

type Result = { kind: string; status: number; url?: string; headers?: Headers };

const request = (host: string, path: string, headers: Record<string, string> = {}, method = "GET") => {
	const url = new URL(`https://${host}${path}`);
	return { method, url: url.href, headers: new Headers({ host, ...headers }), nextUrl: Object.assign(url, { clone: () => new URL(url.href) }) };
};

const run = async (req: ReturnType<typeof request>) => {
	const next = jest.fn(async () => ({ kind: "saas", status: 200 }));
	const response = (await checkAgentSignerHost(next as never)(req as never, {} as never)) as unknown as Result;
	return { response, next };
};

beforeEach(() => {
	process.env.SHIELD360_AGENT_SIGNER_DOMAIN = DOMAIN;
});
afterAll(() => {
	if (saved === undefined) delete process.env.SHIELD360_AGENT_SIGNER_DOMAIN;
	else process.env.SHIELD360_AGENT_SIGNER_DOMAIN = saved;
});

describe("signer hosts", () => {
	it("rewrites the directory to its route, without the session, key or app headers", async () => {
		const { response, next } = await run(
			request(`acme.${DOMAIN}`, `${DIRECTORY}?x=1`, { cookie: "next-auth.session-token=abc", authorization: "Bearer k", "x-database-config-id": "cfg_a", "x-middleware-subrequest": "1" })
		);
		expect(next).not.toHaveBeenCalled();
		expect(response.kind).toBe("rewrite");
		expect(response.url).toBe(`https://acme.${DOMAIN}/api/agent-signing/directory/acme`);
		for (const h of ["cookie", "authorization", "x-database-config-id", "x-middleware-subrequest"]) expect(response.headers?.get(h)).toBeNull();
	});

	it("answers HEAD too, and reads the forwarded host first", async () => {
		expect((await run(request(`acme.${DOMAIN}`, DIRECTORY, {}, "HEAD"))).response.kind).toBe("rewrite");
		const { response } = await run(request("10.0.0.7:3000", DIRECTORY, { "x-forwarded-host": `acme.${DOMAIN}` }));
		expect(response.url).toBe(`https://10.0.0.7:3000/api/agent-signing/directory/acme`);
	});

	it("is a 404 for everything else on a signer host", async () => {
		for (const [path, method] of [
			["/", "GET"],
			["/login", "GET"],
			["/api/agent-signing", "GET"],
			["/api/agent-signing/directory/other", "GET"],
			[DIRECTORY, "POST"],
			[`${DIRECTORY}/x`, "GET"],
		]) {
			const { response, next } = await run(request(`acme.${DOMAIN}`, path, {}, method));
			expect(response.status).toBe(404);
			expect(next).not.toHaveBeenCalled();
		}
	});

	it("is a 404 for the directory route on any other host, and passes everything else on", async () => {
		expect((await run(request("app.shield360.test", "/api/agent-signing/directory/acme"))).response.status).toBe(404);
		expect((await run(request("app.shield360.test", "/API/agent-signing/directory/acme"))).response.status).toBe(404);
		const { response, next } = await run(request("app.shield360.test", "/api/agent-signing"));
		expect(next).toHaveBeenCalled();
		expect(response.kind).toBe("saas");
	});

	it("does nothing on signer-looking hosts when no signer domain is configured", async () => {
		delete process.env.SHIELD360_AGENT_SIGNER_DOMAIN;
		const { next } = await run(request(`acme.${DOMAIN}`, DIRECTORY));
		expect(next).toHaveBeenCalled();
	});
});

describe("signer names and addresses", () => {
	it("reads only a single valid label under the domain", () => {
		expect(signerNameFromHost(`acme.${DOMAIN}`, DOMAIN)).toBe("acme");
		expect(signerNameFromHost(`ACME.${DOMAIN}.:443`, DOMAIN)).toBe("acme");
		expect(signerNameFromHost(`a.b.${DOMAIN}`, DOMAIN)).toBeNull();
		expect(signerNameFromHost(DOMAIN, DOMAIN)).toBeNull();
		expect(signerNameFromHost(`acme.evil${DOMAIN}`, DOMAIN)).toBeNull();
		expect(signerNameFromHost(`acme.${DOMAIN}.evil.com`, DOMAIN)).toBeNull();
	});

	it("puts the full directory URL in the Signature-Agent", () => {
		expect(signerAddress("acme", DOMAIN)).toEqual({
			name: "acme",
			authority: `acme.${DOMAIN}`,
			directoryUrl: `https://acme.${DOMAIN}${DIRECTORY}`,
			signatureAgent: `https://acme.${DOMAIN}${DIRECTORY}`,
		});
	});

	it("accepts only a real domain as the signer domain", () => {
		expect(signerDomain({ SHIELD360_AGENT_SIGNER_DOMAIN: " Agents.Shield360.ai. " })).toBe("agents.shield360.ai");
		for (const bad of ["", "localhost", "http://x.com", "a b.com"]) expect(signerDomain({ SHIELD360_AGENT_SIGNER_DOMAIN: bad })).toBeNull();
	});
});
