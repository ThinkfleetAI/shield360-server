/**
 * @jest-environment node
 *
 * SHIELD: security-first pricing — monitored mailboxes are counted per
 * ORGANIZATION: a connector mailbox seen in two environments counts once, an
 * add-in person whose address is also a connector mailbox counts once, and
 * no raw address is stored (organization-scoped keyed hashes only).
 */
const db = { sessions: [] as { userId: string }[], threats: [] as { organisationId: string; recipientHash: string }[], users: [] as { id: string; email: string }[], watched: [] as { organisationId: string; mailboxKey: string; lastCheckedAt: Date }[] };
const mockPrisma = {
	officeAddinSession: { findMany: jest.fn(async () => Array.from(new Map(db.sessions.map((s) => [s.userId, s])).values())) },
	emailThreat: {
		findMany: jest.fn(async ({ where }: any) => Array.from(new Set(db.threats.filter((t) => t.organisationId === where.organisationId).map((t) => t.recipientHash))).map((recipientHash) => ({ recipientHash }))),
	},
	user: { findMany: jest.fn(async ({ where }: any) => db.users.filter((u) => where.id.in.includes(u.id))) },
	// SHIELD: email connectors — the mailboxes a connector checked in the window.
	emailConnectorMailbox: {
		findMany: jest.fn(async ({ where }: any) =>
			Array.from(new Set(db.watched.filter((w) => w.organisationId === where.connector.organisationId && w.lastCheckedAt >= where.lastCheckedAt.gte && w.lastCheckedAt < where.lastCheckedAt.lt).map((w) => w.mailboxKey))).map((mailboxKey) => ({ mailboxKey }))
		),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));

import { monitoredMailboxes } from "@/lib/base316/pillar-usage";
import { mailboxKey } from "@/lib/security/email-safety/mailbox-key";
import { keyedHash } from "@/lib/security/email-safety/service";

const NOW = new Date("2026-11-20T00:00:00Z");

beforeEach(() => {
	db.sessions = [];
	db.threats = [];
	db.users = [];
	db.watched = [];
	jest.clearAllMocks();
});

describe("mailboxKey", () => {
	it("is the same in every environment of an organization, and differs between organizations", () => {
		expect(mailboxKey("org_a", "Alice@Example.com ")).toBe(mailboxKey("org_a", "alice@example.com"));
		expect(mailboxKey("org_a", "alice@example.com")).not.toBe(mailboxKey("org_b", "alice@example.com"));
		expect(mailboxKey("org_a", "alice@example.com")).not.toBe(keyedHash("org_a", "recipient", "alice@example.com"));
	});

	it("never carries the address", () => {
		const key = mailboxKey("org_a", "alice@example.com");
		expect(key).toMatch(/^[a-f0-9]{32}$/);
		expect(key).not.toContain("alice");
	});
});

describe("monitoredMailboxes", () => {
	it("SHIELD: email connectors — a watched mailbox counts with only safe mail, once alongside its kept threats, and only inside the window", async () => {
		const alice = mailboxKey("org_a", "alice@example.com");
		db.watched = [
			{ organisationId: "org_a", mailboxKey: alice, lastCheckedAt: new Date(NOW.getTime() - 86_400_000) },
			{ organisationId: "org_a", mailboxKey: mailboxKey("org_a", "carol@example.com"), lastCheckedAt: new Date(NOW.getTime() - 86_400_000) },
			{ organisationId: "org_a", mailboxKey: mailboxKey("org_a", "old@example.com"), lastCheckedAt: new Date(NOW.getTime() - 40 * 86_400_000) },
			{ organisationId: "org_b", mailboxKey: mailboxKey("org_b", "dave@example.com"), lastCheckedAt: new Date(NOW.getTime() - 86_400_000) },
		];
		db.threats = [{ organisationId: "org_a", recipientHash: alice }];
		expect(await monitoredMailboxes("org_a", NOW)).toBe(2);
	});

	it("a connector mailbox in two environments counts once", async () => {
		const k = mailboxKey("org_a", "alice@example.com");
		db.threats = [
			{ organisationId: "org_a", recipientHash: k }, // environment 1
			{ organisationId: "org_a", recipientHash: k }, // environment 2
			{ organisationId: "org_a", recipientHash: mailboxKey("org_a", "bob@example.com") },
		];
		expect(await monitoredMailboxes("org_a", NOW)).toBe(2);
	});

	it("an add-in person who is also a connector mailbox counts once; one without counts on their own", async () => {
		db.threats = [{ organisationId: "org_a", recipientHash: mailboxKey("org_a", "alice@example.com") }];
		db.sessions = [{ userId: "u_alice" }, { userId: "u_carol" }];
		db.users = [
			{ id: "u_alice", email: "ALICE@example.com" },
			{ id: "u_carol", email: "carol@example.com" },
		];
		expect(await monitoredMailboxes("org_a", NOW)).toBe(2);
	});

	it("another organization's mailboxes are not counted", async () => {
		db.threats = [{ organisationId: "org_b", recipientHash: mailboxKey("org_b", "alice@example.com") }];
		expect(await monitoredMailboxes("org_a", NOW)).toBe(0);
		expect(mockPrisma.emailThreat.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organisationId: "org_a", source: "connector" }) }));
	});

	it("a person with no address on record still counts", async () => {
		db.sessions = [{ userId: "u_x" }];
		expect(await monitoredMailboxes("org_a", NOW)).toBe(1);
	});
});
