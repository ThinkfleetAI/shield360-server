/**
 * @jest-environment node
 *
 * SHIELD: managed relay — the wire format: a batch or an inbound message
 * verifies only with the key that signed it and only as sent (a tampered
 * payload or signature fails), inbound messages only for their customer and
 * in date, batches only while fresh, licences only while in force, and a
 * connection string only when every part of it is well formed.
 */
import {
	batchFreshness,
	consoleUrlOf,
	decodeRelayToken,
	formatConnection,
	generateRelayKeyPair,
	licenceInForce,
	newEnrolCode,
	parseBatchPayload,
	parseConnection,
	signRelayToken,
	verifyInbound,
	verifyRelaySignature,
} from "@/lib/managed/relay/protocol";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const a = generateRelayKeyPair();
const b = generateRelayKeyPair();

const batch = (over: Record<string, unknown> = {}) => ({
	v: 1,
	kind: "batch",
	customerId: "cust_a",
	batchId: "b1",
	seq: 1,
	issuedAt: NOW.toISOString(),
	licence: null,
	acks: [],
	summary: { alerts: [] },
	...over,
});
const inbound = (over: Record<string, unknown> = {}) => ({
	v: 1,
	kind: "inbound",
	customerId: "cust_a",
	id: "msg1",
	type: "finding",
	issuedAt: NOW.toISOString(),
	expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
	author: "Ana",
	body: { title: "x" },
	...over,
});

describe("signing and verification", () => {
	it("verifies with the signing key only", () => {
		const decoded = decodeRelayToken(signRelayToken(batch(), a.privateKey))!;
		expect(verifyRelaySignature(decoded, a.publicKey)).toBe(true);
		expect(verifyRelaySignature(decoded, b.publicKey)).toBe(false);
		expect(verifyRelaySignature(decoded, "not a key")).toBe(false);
	});

	it("refuses a tampered payload or signature", () => {
		const token = signRelayToken(batch(), a.privateKey);
		const [prefix, payload, signature] = token.split(".");
		const forged = Buffer.from(JSON.stringify(batch({ customerId: "cust_b" }))).toString("base64url");
		const tampered = decodeRelayToken(`${prefix}.${forged}.${signature}`)!;
		expect(verifyRelaySignature(tampered, a.publicKey)).toBe(false);
		const bytes = Buffer.from(signature, "base64url");
		bytes[0] ^= 0xff;
		const bad = decodeRelayToken(`${prefix}.${payload}.${bytes.toString("base64url")}`)!;
		expect(verifyRelaySignature(bad, a.publicKey)).toBe(false);
	});

	it("refuses tokens that are not relay tokens", () => {
		expect(decodeRelayToken("S360L1.e30.AA")).toBeNull();
		expect(decodeRelayToken(123)).toBeNull();
		expect(decodeRelayToken("S360R1.!!.??")).toBeNull();
		expect(decodeRelayToken(`S360R1.${"a".repeat(3 * 1024 * 1024)}.x`)).toBeNull();
	});
});

describe("batch payloads", () => {
	it("reads a well-formed batch and refuses a malformed one", () => {
		expect(parseBatchPayload(batch())?.customerId).toBe("cust_a");
		expect(parseBatchPayload(batch({ seq: 0 }))).toBeNull();
		expect(parseBatchPayload(batch({ customerId: "../x" }))).toBeNull();
		expect(parseBatchPayload(batch({ summary: [] }))).toBeNull();
		expect(parseBatchPayload(batch({ acks: [{ id: "m1", outcome: "maybe" }] }))).toBeNull();
		expect(parseBatchPayload(batch({ licence: { id: "lic", deploymentId: null, expiresAt: "nope", graceDays: 30 } }))).toBeNull();
		expect(parseBatchPayload(batch({ enrol: "short" }))).toBeNull();
	});

	it("is fresh for 15 minutes and not ahead of the clock", () => {
		expect(batchFreshness(NOW.toISOString(), NOW)).toBe("fresh");
		expect(batchFreshness(new Date(NOW.getTime() - 16 * 60_000).toISOString(), NOW)).toBe("expired");
		expect(batchFreshness(new Date(NOW.getTime() + 6 * 60_000).toISOString(), NOW)).toBe("future");
	});

	it("holds a licence in force through its grace only", () => {
		expect(licenceInForce({ expiresAt: "2026-11-20T00:00:00Z", graceDays: 30 }, NOW)).toBe(true);
		expect(licenceInForce({ expiresAt: "2026-10-01T00:00:00Z", graceDays: 30 }, NOW)).toBe(false);
	});
});

describe("inbound messages", () => {
	it("accepts one signed by the console for this customer, in date", () => {
		const check = verifyInbound(signRelayToken(inbound(), a.privateKey), a.publicKey, "cust_a", NOW);
		expect(check.ok).toBe(true);
	});

	it("refuses another key, another customer, expired, future and malformed", () => {
		expect(verifyInbound(signRelayToken(inbound(), b.privateKey), a.publicKey, "cust_a", NOW)).toEqual({ ok: false, reason: "bad_signature" });
		expect(verifyInbound(signRelayToken(inbound(), a.privateKey), a.publicKey, "cust_b", NOW)).toEqual({ ok: false, reason: "wrong_customer" });
		expect(verifyInbound(signRelayToken(inbound({ expiresAt: NOW.toISOString() }), a.privateKey), a.publicKey, "cust_a", NOW)).toEqual({ ok: false, reason: "expired" });
		expect(verifyInbound(signRelayToken(inbound({ issuedAt: new Date(NOW.getTime() + 3_600_000).toISOString() }), a.privateKey), a.publicKey, "cust_a", NOW)).toEqual({ ok: false, reason: "future" });
		expect(verifyInbound(signRelayToken(inbound({ type: "exec" }), a.privateKey), a.publicKey, "cust_a", NOW)).toEqual({ ok: false, reason: "malformed" });
		expect(verifyInbound("garbage", a.publicKey, "cust_a", NOW)).toEqual({ ok: false, reason: "malformed" });
	});
});

describe("connection strings", () => {
	it("round-trips", () => {
		const info = { url: "https://ops.example.com", customerId: "cust_a", code: newEnrolCode(), consoleKey: a.publicKey };
		expect(parseConnection(formatConnection(info))).toEqual(info);
	});

	it("refuses plain http (but localhost), credentials, and bad parts", () => {
		expect(consoleUrlOf("http://ops.example.com")).toBeNull();
		expect(consoleUrlOf("http://localhost:3000")).not.toBeNull();
		expect(consoleUrlOf("https://user:pw@ops.example.com")).toBeNull();
		expect(consoleUrlOf("https://ops.example.com/?x=1")).toBeNull();
		const good = { url: "https://ops.example.com", customerId: "cust_a", code: newEnrolCode(), consoleKey: a.publicKey };
		expect(parseConnection(formatConnection({ ...good, url: "http://ops.example.com" }))).toBeNull();
		expect(parseConnection(formatConnection({ ...good, code: "short" }))).toBeNull();
		expect(parseConnection(formatConnection({ ...good, consoleKey: "nope" }))).toBeNull();
		expect(parseConnection("S360C1.%%%")).toBeNull();
		expect(parseConnection(42)).toBeNull();
	});
});
