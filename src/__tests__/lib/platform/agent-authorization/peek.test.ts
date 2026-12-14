import { passportFromInput, peekPassport } from "@/lib/platform/agent-authorization/passports/peek";

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const token = (header: unknown, claims: unknown) => `${b64url(header)}.${b64url(claims)}.c2ln`;

const CLAIMS = {
	iss: "https://app.shield360.ai",
	sub: "agent:a1",
	aud: "api.example.com",
	iat: 1_800_000_000,
	exp: 1_800_000_300,
	jti: "j1",
	agent: { id: "a1", name: "Invoice bot", status: "enrolled" },
	operator: { id: "o1", name: "Acme", domain: "acme.com" },
	act: { sub: "p1", domain: "acme.com", assurance: "delegated" },
	scope: "invoices:read invoices:pay",
};

describe("peekPassport", () => {
	it("reads what a passport claims", () => {
		const p = peekPassport(token({ alg: "EdDSA", typ: "shield360-agent+jwt", kid: "k" }, CLAIMS));
		expect(p).toEqual({
			iss: "https://app.shield360.ai",
			aud: "api.example.com",
			issuedAt: new Date(1_800_000_000_000),
			expiresAt: new Date(1_800_000_300_000),
			agentName: "Invoice bot",
			agentStatus: "enrolled",
			operatorName: "Acme",
			operatorDomain: "acme.com",
			assurance: "delegated",
			scopes: ["invoices:read", "invoices:pay"],
		});
	});

	it("accepts the header pasted with its name", () => {
		const t = token({ typ: "shield360-agent+jwt" }, CLAIMS);
		expect(passportFromInput(`Shield360-Agent: ${t}\n`)).toBe(t);
		expect(peekPassport(`shield360-agent:${t}`)?.agentName).toBe("Invoice bot");
	});

	it("is null for anything that is not a Shield360 passport", () => {
		expect(peekPassport("")).toBeNull();
		expect(peekPassport("not a token")).toBeNull();
		expect(peekPassport("a.b")).toBeNull();
		expect(peekPassport(token({ typ: "JWT" }, CLAIMS))).toBeNull();
		expect(peekPassport(`${b64url({ typ: "shield360-agent+jwt" })}.%%%.sig`)).toBeNull();
		expect(peekPassport(`${b64url({ typ: "shield360-agent+jwt" })}.${b64url([1, 2])}.sig`)).toBeNull();
		expect(peekPassport("x".repeat(20_000))).toBeNull();
	});

	it("leaves out fields of the wrong type", () => {
		const p = peekPassport(token({ typ: "shield360-agent+jwt" }, { aud: 5, exp: "soon", agent: "bot", scope: "" }));
		expect(p).toMatchObject({ aud: null, expiresAt: null, agentName: null, scopes: [] });
	});
});
