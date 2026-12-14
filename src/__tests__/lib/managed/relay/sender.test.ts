/**
 * @jest-environment node
 *
 * SHIELD: managed relay — the sender: a batch is signed with the install's
 * key (and verifies only with it), carries the enrolment code and public key
 * until the console pins it, is redacted, carries pending acknowledgements;
 * nothing is sent without a current grant, with a licence not in force, or
 * with the kill switch set; a failed post is retried with the same signed
 * batch (so the console sees one batch id) and then backs off.
 */
type Row = Record<string, any>;
const relayRow: Row = {};

var mockDb: Row = {
	managedRelay: {
		update: jest.fn(async ({ data }: Row) => {
			if (data.seq?.increment) {
				relayRow.seq += data.seq.increment;
				return { seq: relayRow.seq };
			}
			Object.assign(relayRow, data);
			return relayRow;
		}),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/utils/crypto", () => ({
	encryptValue: (v: string) => `enc:${v}`,
	decryptValue: (v: string) => (v.startsWith("enc:") ? v.slice(4) : v),
	isEncrypted: () => false,
}));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/managed/targets", () => ({ currentGrantTier: jest.fn(async () => ({ id: "grant_1", providerKey: "shield360", tier: "guard", responseTargets: null })) }));
jest.mock("@/lib/licensing/required", () => ({ licenseRequired: jest.fn(() => false) }));
jest.mock("@/lib/licensing/status", () => ({ getLicenseStatus: jest.fn() }));
jest.mock("@/lib/managed/relay/summary", () => ({
	buildRawSummary: jest.fn(async () => ({ alerts: [{ id: "al_1", severity: "critical", status: "firing", title: "secret title", body: "payload" }], private: { x: 1 } })),
}));
jest.mock("@/lib/managed/relay/inbound", () => ({ applyInbound: jest.fn(async () => [{ id: "m_new", outcome: "applied", ref: "f_1" }]) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { decodeRelayToken, generateRelayKeyPair, newEnrolCode, verifyRelaySignature } from "@/lib/managed/relay/protocol";
import { relayBackoffMinutes, sendRelayBatch } from "@/lib/managed/relay/sender";
import { currentGrantTier } from "@/lib/managed/targets";
import { licenseRequired } from "@/lib/licensing/required";
import { getLicenseStatus } from "@/lib/licensing/status";
import { applyInbound } from "@/lib/managed/relay/inbound";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const install = generateRelayKeyPair();
const consoleKey = generateRelayKeyPair();
const code = newEnrolCode();
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

function reset(over: Row = {}) {
	for (const key of Object.keys(relayRow)) delete relayRow[key];
	Object.assign(relayRow, {
		id: "relay_1",
		organisationId: "org_a",
		providerKey: "shield360",
		consoleUrl: "https://ops.example.com",
		customerId: "cust_a",
		consoleKey: consoleKey.publicKey,
		enrolCode: `enc:${code}`,
		publicKey: install.publicKey,
		privateKey: `enc:${install.privateKey}`,
		keyPinnedAt: null,
		enabled: true,
		optIns: [],
		seq: 4,
		pendingAcks: [{ id: "m_old", outcome: "applied", ref: "f_0" }],
		fullSentAt: null,
		failures: 0,
		...over,
	});
}

const ok = (data: Row = {}) => ({ status: 200, json: async () => ({ data: { accepted: true, keyPinned: true, inbound: ["t1"], ...data } }) }) as unknown as Response;
const fail = (status: number, code?: string) => ({ status, json: async () => (code ? { code } : null) }) as unknown as Response;
const sentBatch = (fetchImpl: jest.Mock, call = 0) => {
	const body = JSON.parse(fetchImpl.mock.calls[call][1].body);
	return { token: body.batch as string, decoded: decodeRelayToken(body.batch)! };
};

beforeEach(() => {
	jest.clearAllMocks();
	reset();
	mocked(licenseRequired).mockReturnValue(false);
	mocked(currentGrantTier).mockResolvedValue({ id: "grant_1", providerKey: "shield360", tier: "guard", responseTargets: null });
});

const deps = (fetchImpl: jest.Mock, env: Row = {}) => ({ now: NOW, env, fetchImpl, sleep: async () => undefined });

it("posts one signed, redacted batch to the console's ingest address, enrolling the first time", async () => {
	const fetchImpl: jest.Mock = jest.fn(async () => ok());
	const result = await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl));
	expect(result).toEqual({ ok: true, applied: 1 });
	expect(fetchImpl.mock.calls[0][0]).toBe("https://ops.example.com/api/ops/ingest");
	const { decoded } = sentBatch(fetchImpl);
	expect(verifyRelaySignature(decoded, install.publicKey)).toBe(true);
	expect(verifyRelaySignature(decoded, consoleKey.publicKey)).toBe(false);
	const payload = decoded.raw as Row;
	expect(payload).toMatchObject({ customerId: "cust_a", seq: 5, enrol: code, publicKey: install.publicKey, licence: null, acks: [{ id: "m_old", outcome: "applied", ref: "f_0" }] });
	expect(payload.summary).toEqual({ alerts: [{ id: "al_1", severity: "critical", status: "firing" }] });
	expect(mocked(applyInbound)).toHaveBeenCalledWith(expect.objectContaining({ organisationId: "org_a", customerId: "cust_a", consoleKey: consoleKey.publicKey }), ["t1"], NOW);
	expect(relayRow).toMatchObject({ keyPinnedAt: NOW, enrolCode: null, pendingAcks: [{ id: "m_new", outcome: "applied", ref: "f_1" }], failures: 0, lastError: null, fullSentAt: NOW });
});

it("sends no code and no key once pinned", async () => {
	reset({ keyPinnedAt: NOW, enrolCode: null });
	const fetchImpl: jest.Mock = jest.fn(async () => ok());
	await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl));
	const payload = sentBatch(fetchImpl).decoded.raw as Row;
	expect(payload.enrol).toBeUndefined();
	expect(payload.publicKey).toBeUndefined();
});

it("sends opt-in fields only when opted in", async () => {
	reset({ optIns: ["titles"] });
	const fetchImpl: jest.Mock = jest.fn(async () => ok());
	await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl));
	expect((sentBatch(fetchImpl).decoded.raw as Row).summary.alerts[0].title).toBe("secret title");
});

it("sends nothing without a current grant, with the kill switch, or without a licence in force", async () => {
	const fetchImpl: jest.Mock = jest.fn(async () => ok());
	mocked(currentGrantTier).mockResolvedValue(null);
	expect(await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl))).toEqual({ ok: false, error: "no_grant" });
	mocked(currentGrantTier).mockResolvedValue({ id: "g", providerKey: "other", tier: "guard", responseTargets: null });
	expect(await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl))).toEqual({ ok: false, error: "no_grant" });
	mocked(currentGrantTier).mockResolvedValue({ id: "g", providerKey: "shield360", tier: "guard", responseTargets: null });
	expect(await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl, { SHIELD360_MANAGED_RELAY: "off" }))).toEqual({ ok: false, error: "switched_off" });
	mocked(licenseRequired).mockReturnValue(true);
	mocked(getLicenseStatus).mockResolvedValue({ required: true, state: "read_only", license: { licenseId: "lic_1", expiresAt: "2026-01-01T00:00:00Z", graceDays: 30 } });
	expect(await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl))).toEqual({ ok: false, error: "licence" });
	expect(fetchImpl).not.toHaveBeenCalled();
});

it("carries the licence in force on a self-hosted install", async () => {
	mocked(licenseRequired).mockReturnValue(true);
	mocked(getLicenseStatus).mockResolvedValue({ required: true, state: "valid", deploymentId: "dep_1", license: { licenseId: "lic_1", expiresAt: "2027-06-01T00:00:00.000Z", graceDays: 30 } });
	const fetchImpl: jest.Mock = jest.fn(async () => ok());
	await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl));
	expect((sentBatch(fetchImpl).decoded.raw as Row).licence).toEqual({ id: "lic_1", deploymentId: "dep_1", expiresAt: "2027-06-01T00:00:00.000Z", graceDays: 30 });
});

it("retries the same signed batch on a server error, then backs off", async () => {
	const fetchImpl: jest.Mock = jest.fn(async () => fail(503));
	const result = await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl));
	expect(result).toEqual({ ok: false, error: "http_503" });
	expect(fetchImpl).toHaveBeenCalledTimes(3);
	const tokens = fetchImpl.mock.calls.map((_, i) => sentBatch(fetchImpl, i).token);
	expect(new Set(tokens).size).toBe(1);
	expect(relayRow).toMatchObject({ failures: 1, lastError: "http_503", nextAttemptAt: new Date(NOW.getTime() + 60_000) });
	// Pending acknowledgements wait for a batch that lands.
	expect(relayRow.pendingAcks).toEqual([{ id: "m_old", outcome: "applied", ref: "f_0" }]);
});

it("does not retry a refusal, and keeps its code", async () => {
	const fetchImpl: jest.Mock = jest.fn(async () => fail(401, "key_mismatch"));
	expect(await sendRelayBatch({ ...relayRow } as never, deps(fetchImpl))).toEqual({ ok: false, error: "key_mismatch" });
	expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it("backs off 1, 2, 4 … up to 60 minutes", () => {
	expect([1, 2, 3, 7, 20].map(relayBackoffMinutes)).toEqual([1, 2, 4, 60, 60]);
});
