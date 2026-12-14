/**
 * @jest-environment node
 */

// SHIELD: licensing — the signed revocation list (S360R1): signing and
// verifying, tampering, unknown kids, the newest-wins rule and merging with
// the ids built into the release.

import {
	buildRevocationPayload,
	mergeRevoked,
	newestList,
	signRevocationList,
	verifyRevocationList,
	type RevocationPayload,
} from "@/lib/licensing/revocations";
import { verifyLicense } from "@/lib/licensing/verify";
import { makeLicense, makeRevocations, makeTestKeys, revocationPayloadFor, signRevocations } from "../../../../test-support/licensing";

const keys = makeTestKeys();
const KEYS = { [keys.kid]: keys.publicSpki };
const NOW = Date.parse("2026-10-15T12:00:00.000Z");

describe("verifyRevocationList", () => {
	it("verifies a list signed with a listed key", () => {
		const result = verifyRevocationList(makeRevocations(keys, { revoked: ["lic_a", "lic_b", "lic_a"] }, NOW), { keys: KEYS });
		expect(result).toEqual({
			ok: true,
			list: { v: 1, kid: keys.kid, issuedAt: new Date(NOW).toISOString(), sequence: NOW, revoked: ["lic_a", "lic_b"] },
		});
	});

	it("round-trips what signRevocationList signs", () => {
		const payload = buildRevocationPayload(keys.kid, ["lic_z", "lic_a"], new Date(NOW));
		const token = signRevocationList(payload, keys.privateKey);
		expect(token.startsWith("S360R1.")).toBe(true);
		const result = verifyRevocationList(token, { keys: KEYS });
		expect(result.ok && result.list.revoked).toEqual(["lic_a", "lic_z"]);
	});

	it("refuses a list whose payload was changed after signing", () => {
		const [prefix, , signature] = makeRevocations(keys, {}, NOW).split(".");
		const forged = Buffer.from(JSON.stringify(revocationPayloadFor(keys, { revoked: [] }, NOW))).toString("base64url");
		expect(verifyRevocationList(`${prefix}.${forged}.${signature}`, { keys: KEYS })).toEqual({ ok: false, reason: "bad_signature" });
	});

	it("refuses a list signed by another key under a listed kid", () => {
		const other = makeTestKeys(keys.kid);
		expect(verifyRevocationList(makeRevocations(other, {}, NOW), { keys: KEYS })).toEqual({ ok: false, reason: "bad_signature" });
	});

	it("refuses a list naming a kid this release does not know", () => {
		const stranger = makeTestKeys("someone-else");
		expect(verifyRevocationList(makeRevocations(stranger, {}, NOW), { keys: KEYS })).toEqual({ ok: false, reason: "unknown_key" });
	});

	it("does not accept a license as a revocation list, or the reverse", () => {
		expect(verifyRevocationList(makeLicense(keys), { keys: KEYS })).toEqual({ ok: false, reason: "malformed" });
		expect(verifyLicense(makeRevocations(keys), { keys: KEYS }).ok).toBe(false);
	});

	it.each([
		["not a string", 42],
		["empty", ""],
		["wrong prefix", "S360L1.abc.def"],
		["two parts", "S360R1.abc"],
		["bad base64url", "S360R1.a+b.c/d"],
	])("calls a %s list malformed", (_label, token) => {
		expect(verifyRevocationList(token, { keys: KEYS })).toEqual({ ok: false, reason: "malformed" });
	});

	it.each([
		["a newer version", { v: 2 }, "unsupported_version"],
		["a non-integer sequence", { sequence: 1.5 }, "malformed"],
		["an id with spaces", { revoked: ["lic a"] }, "malformed"],
		["an extra field", { customer: "Acme" }, "malformed"],
		["a date that is not ISO", { issuedAt: "yesterday" }, "malformed"],
	])("refuses a signed list with %s", (_label, override, reason) => {
		const token = signRevocations(keys, revocationPayloadFor(keys, override, NOW));
		expect(verifyRevocationList(token, { keys: KEYS })).toEqual({ ok: false, reason });
	});
});

describe("buildRevocationPayload", () => {
	it("uses the signing time as the sequence, and always moves forward", () => {
		expect(buildRevocationPayload(keys.kid, [], new Date(NOW)).sequence).toBe(NOW);
		// A clock that stepped back, or a second list in the same millisecond.
		expect(buildRevocationPayload(keys.kid, [], new Date(NOW), NOW + 5000).sequence).toBe(NOW + 5001);
	});

	it("holds sorted, unique license ids and nothing else", () => {
		const payload = buildRevocationPayload(keys.kid, ["lic_b", "lic_a", "lic_b"], new Date(NOW));
		expect(Object.keys(payload).sort()).toEqual(["issuedAt", "kid", "revoked", "sequence", "v"]);
		expect(payload.revoked).toEqual(["lic_a", "lic_b"]);
	});
});

describe("newestList and mergeRevoked", () => {
	const list = (sequence: number, revoked: string[]): { list: RevocationPayload } => ({
		list: { v: 1, kid: keys.kid, issuedAt: new Date(sequence).toISOString(), sequence, revoked },
	});

	it("picks the highest sequence, so an older list never wins", () => {
		const older = list(NOW - 1000, ["lic_old"]);
		const newer = list(NOW, ["lic_new"]);
		expect(newestList([newer, older])).toBe(newer);
		expect(newestList([older, null, newer])).toBe(newer);
		expect(newestList([null, undefined])).toBeNull();
	});

	it("adds the list to the ids built into the release", () => {
		const merged = mergeRevoked(list(NOW, ["lic_listed"]).list, new Set(["lic_builtin"]));
		expect(Array.from(merged).sort()).toEqual(["lic_builtin", "lic_listed"]);
	});

	it("keeps the built-in ids when there is no list", () => {
		const builtIn = new Set(["lic_builtin"]);
		expect(mergeRevoked(null, builtIn)).toBe(builtIn);
	});

	it("makes verifyLicense refuse a listed license as revoked", () => {
		const token = makeLicense(keys, { licenseId: "lic_listed" });
		const revoked = mergeRevoked(list(NOW, ["lic_listed"]).list, new Set());
		expect(verifyLicense(token, { keys: KEYS, revoked: new Set() }).ok).toBe(true);
		expect(verifyLicense(token, { keys: KEYS, revoked })).toMatchObject({ ok: false, reason: "revoked" });
	});
});
