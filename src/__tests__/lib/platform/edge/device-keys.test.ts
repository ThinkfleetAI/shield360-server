/**
 * @jest-environment node
 *
 * SHIELD: trusted device keys — reading a device's public key in every form
 * a device sends it (SPKI base64 or base64url, JWK, raw point) into the one
 * form Edge reads, refusing other curves, points off the curve and private
 * keys; and checking a device signature in both encodings Edge accepts.
 */
import { generateKeyPairSync, sign, webcrypto } from "crypto";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN } from "@/constants/route";
import { deviceSigningMessage, isPrivateJwk, normalizeDevicePublicKey, pairingCodeHash, userRefDigest, verifyDeviceSignature } from "@/lib/platform/edge/device-keys";

const pair = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });

it("reads SPKI (base64 and base64url), JWK and the raw point to the same 87-character point", () => {
	const { publicKey } = pair();
	const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
	const jwk = publicKey.export({ format: "jwk" });
	const want = normalizeDevicePublicKey(der.toString("base64"));
	expect(want).toHaveLength(87);
	expect(Buffer.from(want!, "base64url")[0]).toBe(4);
	expect(normalizeDevicePublicKey(der.toString("base64url"))).toBe(want);
	expect(normalizeDevicePublicKey(jwk)).toBe(want);
	expect(normalizeDevicePublicKey(want)).toBe(want);
	expect(normalizeDevicePublicKey(` ${der.toString("base64")} `)).toBe(want);
});

it("reads a WebCrypto SPKI export", async () => {
	const keys = (await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as webcrypto.CryptoKeyPair;
	const spki = Buffer.from(await webcrypto.subtle.exportKey("spki", keys.publicKey)).toString("base64");
	const point = normalizeDevicePublicKey(spki)!;
	const sig = Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, Buffer.from(deviceSigningMessage(1, "get", "/a")))).toString("base64url");
	expect(verifyDeviceSignature(point, "1\nGET\n/a", sig)).toBe(true);
});

it("refuses other curves, other key types, points off the curve, private keys and junk", () => {
	const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).publicKey;
	const ed = generateKeyPairSync("ed25519").publicKey;
	const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey;
	for (const k of [p384, ed, rsa]) expect(normalizeDevicePublicKey((k.export({ format: "der", type: "spki" }) as Buffer).toString("base64"))).toBeNull();
	expect(normalizeDevicePublicKey(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url"))).toBeNull();
	const priv = pair().privateKey.export({ format: "jwk" });
	expect(isPrivateJwk(priv)).toBe(true);
	expect(normalizeDevicePublicKey(priv)).toBeNull();
	for (const junk of ["", "a".repeat(2000), "not base64!", 42, null, [], { kty: "EC", crv: "P-256" }]) expect(normalizeDevicePublicKey(junk)).toBeNull();
});

it("verifies raw r||s and DER signatures over Edge's message, and nothing else", () => {
	const { publicKey, privateKey } = pair();
	const point = normalizeDevicePublicKey(publicKey.export({ format: "jwk" }))!;
	const msg = deviceSigningMessage(1700000000, "post", "/api/devices/pairings");
	expect(msg).toBe("1700000000\nPOST\n/api/devices/pairings");
	const raw = sign("sha256", Buffer.from(msg), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
	const der = sign("sha256", Buffer.from(msg), { key: privateKey, dsaEncoding: "der" }).toString("base64url");
	expect(verifyDeviceSignature(point, msg, raw)).toBe(true);
	expect(verifyDeviceSignature(point, msg, der)).toBe(true);
	expect(verifyDeviceSignature(point, `${msg}x`, raw)).toBe(false);
	expect(verifyDeviceSignature(normalizeDevicePublicKey(pair().publicKey.export({ format: "jwk" }))!, msg, raw)).toBe(false);
	expect(verifyDeviceSignature(point, msg, undefined)).toBe(false);
	expect(verifyDeviceSignature(point, msg, "!!")).toBe(false);
});

it("hashes user ids and codes with a key, per environment", () => {
	expect(userRefDigest("u_1")).toMatch(/^[0-9a-f]{24}$/);
	expect(userRefDigest("u_1")).not.toBe(userRefDigest("u_2"));
	expect(pairingCodeHash("cfg_a", "123456")).not.toBe(pairingCodeHash("cfg_b", "123456"));
	expect(pairingCodeHash("cfg_a", "123456")).not.toContain("123456");
});

it("puts the device API behind an API key and the kiosk routes outside the session", () => {
	expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).toContain("/api/devices");
	expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN).toContain("/api/devices/");
	expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toContain("/api/devices/pairings");
	expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN).toContain("/api/devices/pairings/");
	expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).not.toContain("/api/devices");
	expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toContain("/api/edge/devices");
});
