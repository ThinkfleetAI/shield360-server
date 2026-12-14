import { createHash, generateKeyPairSync, verify } from "crypto";
import {
	EDGE_POLICY_JWS_TYPE,
	EDGE_POLICY_KEY_HEADER,
	EDGE_POLICY_SIGNATURE_HEADER,
	EDGE_POLICY_TTL_SECONDS,
	edgePolicySignatureHeaders,
	edgePolicySigningEnabled,
} from "@/lib/platform/edge/policy-signing";

// SHIELD: security — what Edge verifies (cli/internal/edge/policy_signature.go):
// EdDSA, the typ, the body's SHA-256, iat/exp and the instance.
describe("Edge policy signing", () => {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	const key = {
		keyId: "kid-1",
		privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
		publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
	};
	const now = new Date("2026-11-20T12:00:00.000Z");
	const body = JSON.stringify({ version: "p1", edgeWaf: { access: { allow: ["10.0.0.0/8"] } } });

	it("signs the exact body for one instance, verifiable with the named key", () => {
		const h = edgePolicySignatureHeaders(body, "dev-1", key, now);
		const [head, claims, sig] = h[EDGE_POLICY_SIGNATURE_HEADER].split(".");
		const header = JSON.parse(Buffer.from(head, "base64url").toString());
		expect(header).toEqual({ alg: "EdDSA", typ: EDGE_POLICY_JWS_TYPE, kid: "kid-1" });
		const c = JSON.parse(Buffer.from(claims, "base64url").toString());
		expect(c).toEqual({
			v: 1,
			sha256: createHash("sha256").update(body).digest("hex"),
			iat: now.getTime() / 1000,
			exp: now.getTime() / 1000 + EDGE_POLICY_TTL_SECONDS,
			sub: "dev-1",
		});
		expect(verify(null, Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(sig, "base64url"))).toBe(true);
		const jwk = JSON.parse(h[EDGE_POLICY_KEY_HEADER]);
		expect(jwk).toMatchObject({ kty: "OKP", crv: "Ed25519", kid: "kid-1" });
		expect(Buffer.from(jwk.x, "base64url")).toHaveLength(32);
	});

	it("a changed body no longer matches the signed hash", () => {
		const h = edgePolicySignatureHeaders(body, "dev-1", key, now);
		const c = JSON.parse(Buffer.from(h[EDGE_POLICY_SIGNATURE_HEADER].split(".")[1], "base64url").toString());
		expect(c.sha256).not.toBe(createHash("sha256").update(body.replace("10.0.0.0/8", "0.0.0.0/0")).digest("hex"));
	});

	it("signing is on unless turned off", () => {
		expect(edgePolicySigningEnabled({})).toBe(true);
		expect(edgePolicySigningEnabled({ SHIELD360_EDGE_POLICY_SIGNING: "off" })).toBe(false);
		expect(edgePolicySigningEnabled({ SHIELD360_EDGE_POLICY_SIGNING: "on" })).toBe(true);
	});
});
