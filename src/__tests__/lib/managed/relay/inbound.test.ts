/**
 * @jest-environment node
 *
 * SHIELD: managed relay — what comes back from the console is applied only
 * through the existing managed code (createFinding, createActionRequest,
 * triggerPlaybook, recordFirstResponse), once per message id, with the
 * provider's current grant and tier checked here, never on the console's
 * word; a forged, misdirected or expired message is refused and audited, and
 * the kill switch stops everything.
 */
type Row = Record<string, any>;
const seen: Row[] = [];

var mockDb: Row = {
	managedRelayInbound: {
		findUnique: jest.fn(async ({ where }: Row) => seen.find((s) => s.organisationId === where.organisationId_messageId.organisationId && s.messageId === where.organisationId_messageId.messageId) ?? null),
		create: jest.fn(async ({ data }: Row) => {
			if (seen.some((s) => s.organisationId === data.organisationId && s.messageId === data.messageId)) throw Object.assign(new Error("dup"), { code: "P2002" });
			seen.push({ ...data });
			return data;
		}),
		update: jest.fn(async ({ where, data }: Row) => Object.assign(seen.find((s) => s.organisationId === where.organisationId_messageId.organisationId && s.messageId === where.organisationId_messageId.messageId)!, data)),
	},
	managedPlaybook: { findFirst: jest.fn(async ({ where }: Row) => (where.id === "pb_1" && where.organisationId === "org_a" ? { template: "block_address" } : null)) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/managed/targets", () => ({ currentGrantTier: jest.fn(async () => ({ id: "grant_1", providerKey: "shield360", tier: "guard_plus", responseTargets: null })) }));
jest.mock("@/lib/managed/findings", () => ({
	createFinding: jest.fn(async () => ({ finding: { id: "f_new" }, created: true })),
	recordFirstResponse: jest.fn(async (_org: string, id: string) => id === "f_1"),
}));
jest.mock("@/lib/managed/actions", () => ({ createActionRequest: jest.fn(async () => ({ id: "act_1", status: "pending" })) }));
jest.mock("@/lib/managed/playbooks", () => ({ triggerPlaybook: jest.fn(async () => ({ id: "act_2", status: "executed" })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { generateRelayKeyPair, signRelayToken } from "@/lib/managed/relay/protocol";
import { applyInbound } from "@/lib/managed/relay/inbound";
import { createFinding, recordFirstResponse } from "@/lib/managed/findings";
import { createActionRequest } from "@/lib/managed/actions";
import { triggerPlaybook } from "@/lib/managed/playbooks";
import { currentGrantTier } from "@/lib/managed/targets";
import { writeAuditEvent } from "@/lib/audit/record";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const consoleKey = generateRelayKeyPair();
const other = generateRelayKeyPair();
const relay = { organisationId: "org_a", customerId: "cust_a", consoleKey: consoleKey.publicKey, providerKey: "shield360" };
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

let n = 0;
const message = (type: string, body: Row, over: Row = {}, key = consoleKey) =>
	signRelayToken({ v: 1, kind: "inbound", customerId: "cust_a", id: `m${++n}`, type, issuedAt: NOW.toISOString(), expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(), author: "Ana (Shield360)", body, ...over }, key.privateKey);

const finding = { severity: "high", category: "data", title: "Exfil pattern", summary: "Seen on two hosts" };
const action = { findingId: "f_1", kind: "block_address", params: { address: "203.0.113.7" }, reason: "Credential stuffing" };

beforeEach(() => {
	jest.clearAllMocks();
	seen.length = 0;
	delete process.env.SHIELD360_MANAGED_RELAY;
	mocked(currentGrantTier).mockResolvedValue({ id: "grant_1", providerKey: "shield360", tier: "guard_plus", responseTargets: null });
});

it("applies a finding through createFinding, with no user id and an external id", async () => {
	const acks = await applyInbound(relay, [message("finding", finding)], NOW);
	expect(acks).toEqual([{ id: `m${n}`, outcome: "applied", ref: "f_new" }]);
	expect(mocked(createFinding)).toHaveBeenCalledWith("org_a", expect.objectContaining({ userId: null, name: "Ana (Shield360)", providerKey: "shield360" }), expect.objectContaining({ title: "Exfil pattern", externalId: `relay:m${n}` }));
	expect(mocked(writeAuditEvent).mock.calls.map((c) => c[0].action)).toContain("managed.relay.inbound.apply");
});

it("applies a message once however often it is resent", async () => {
	const token = message("action", action);
	const first = await applyInbound(relay, [token], NOW);
	const again = await applyInbound(relay, [token, token], NOW);
	expect(mocked(createActionRequest)).toHaveBeenCalledTimes(1);
	expect(first[0]).toMatchObject({ outcome: "applied", ref: "act_1" });
	expect(again).toEqual([first[0], first[0]]);
});

it("proposes an action (never runs it) and triggers a playbook only through their own code", async () => {
	await applyInbound(relay, [message("action", action), message("playbook_trigger", { playbookId: "pb_1", params: { address: "203.0.113.9" }, reason: "Confirmed attack" })], NOW);
	expect(mocked(createActionRequest)).toHaveBeenCalledWith("org_a", expect.objectContaining({ userId: null, grantId: "grant_1" }), expect.objectContaining({ findingId: "f_1", params: { kind: "block_address", address: "203.0.113.7" } }), NOW);
	expect(mocked(triggerPlaybook)).toHaveBeenCalledWith("org_a", "pb_1", expect.objectContaining({ userId: null }), expect.objectContaining({ params: { kind: "block_address", address: "203.0.113.9" } }), { now: NOW });
});

it("records a reply as the provider's response, and refuses one for a finding that is not here", async () => {
	const acks = await applyInbound(relay, [message("reply", { findingId: "f_1", note: "Looking now" }), message("reply", { findingId: "f_9", note: "?" })], NOW);
	expect(mocked(recordFirstResponse)).toHaveBeenCalledWith("org_a", "f_1", "Looking now", NOW);
	expect(acks.map((a) => a.outcome)).toEqual(["applied", "refused"]);
});

it("checks the grant and the tier here, not on the console's word", async () => {
	mocked(currentGrantTier).mockResolvedValue({ id: "grant_1", providerKey: "shield360", tier: "watch", responseTargets: null });
	const acks = await applyInbound(relay, [message("action", action), message("playbook_trigger", { playbookId: "pb_1", params: { address: "203.0.113.9" }, reason: "x" })], NOW);
	expect(acks.map((a) => a.reason)).toEqual(["tier", "tier"]);
	mocked(currentGrantTier).mockResolvedValue({ id: "grant_1", providerKey: "shield360", tier: "guard", responseTargets: null });
	expect((await applyInbound(relay, [message("playbook_trigger", { playbookId: "pb_1", params: { address: "203.0.113.9" }, reason: "x" })], NOW))[0].reason).toBe("tier");
	mocked(currentGrantTier).mockResolvedValue(null);
	expect((await applyInbound(relay, [message("finding", finding)], NOW))[0].reason).toBe("no_grant");
	expect(mocked(createActionRequest)).not.toHaveBeenCalled();
	expect(mocked(triggerPlaybook)).not.toHaveBeenCalled();
	expect(mocked(createFinding)).not.toHaveBeenCalled();
});

it("refuses invalid content with the customer's own parsers", async () => {
	const acks = await applyInbound(relay, [message("finding", { ...finding, severity: "apocalyptic" }), message("action", { ...action, params: { address: "10.0.0.1" } }), message("playbook_trigger", { playbookId: "pb_other", params: {}, reason: "x" })], NOW);
	expect(acks.map((a) => a.reason)).toEqual(["invalid", "invalid", "not_found"]);
});

it("refuses forged, misdirected and expired messages, and records nothing as seen", async () => {
	const acks = await applyInbound(
		relay,
		[
			message("finding", finding, {}, other),
			message("finding", finding, { customerId: "cust_b" }),
			message("finding", finding, { expiresAt: new Date(NOW.getTime() - 1).toISOString() }),
			"not a token",
		],
		NOW
	);
	expect(acks.map((a) => a.reason)).toEqual(["bad_signature", "wrong_customer", "expired"]);
	expect(seen).toHaveLength(0);
	expect(mocked(createFinding)).not.toHaveBeenCalled();
	expect(mocked(writeAuditEvent).mock.calls.filter((c) => c[0].action === "managed.relay.inbound.refuse")).toHaveLength(4);
});

it("applies nothing with the kill switch set", async () => {
	process.env.SHIELD360_MANAGED_RELAY = "off";
	expect(await applyInbound(relay, [message("finding", finding)], NOW)).toEqual([]);
	expect(mocked(createFinding)).not.toHaveBeenCalled();
});
