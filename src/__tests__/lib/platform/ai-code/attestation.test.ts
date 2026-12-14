/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { attestationKey: { findUnique: jest.fn(), create: jest.fn() } } }));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}`, decryptValue: (v: string) => v.replace(/^enc:/, "") }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));

import prisma from "@/lib/prisma";
import { connectorDataCollector } from "@/lib/platform/common";
import {
	ATTESTATION_TYPE,
	attestationRow,
	buildAttestation,
	canonicalJson,
	getAttestationKey,
	keyIdOf,
	listAttestations,
	readAttestation,
	signPayload,
	verifyPayload,
} from "@/lib/platform/ai-code/attestation";

const db = prisma as unknown as { attestationKey: { findUnique: jest.Mock; create: jest.Mock } };
const collector = connectorDataCollector as jest.Mock;

describe("canonicalJson", () => {
	it("orders keys and drops undefined so the same facts always sign the same bytes", () => {
		expect(canonicalJson({ b: 1, a: [{ z: true, y: null }], c: undefined })).toBe('{"a":[{"y":null,"z":true}],"b":1}');
		expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
	});
});

describe("buildAttestation", () => {
	it("states shares per file and overall, sorts what it lists, and never carries a line of code", () => {
		const a = buildAttestation({
			repoKey: "github.com/acme/app",
			sha: "abc",
			committedAt: "2026-09-22T10:00:00Z",
			author: "jo",
			files: [
				{ path: "src/b.ts", addedLines: 10, agentLines: 8 },
				{ path: "src/a.ts", addedLines: 30, agentLines: 12 },
			],
			sessions: ["s2", "s1"],
			vendors: ["cursor", "claude-code"],
			models: ["gpt-5", "claude-opus-5-5"],
			ledgerWindowDays: 30,
			keyId: "k1",
			issuedAt: new Date("2026-09-25T00:00:00Z"),
		});
		expect(a.type).toBe(ATTESTATION_TYPE);
		expect(a.summary).toEqual({ addedLines: 40, agentLines: 20, agentShare: 0.5, files: 2, sessions: 2 });
		expect(a.files.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
		expect(a.agents).toEqual({ vendors: ["claude-code", "cursor"], models: ["claude-opus-5-5", "gpt-5"], sessions: ["s1", "s2"] });
		expect(JSON.stringify(a)).not.toMatch(/const |function |import /);
	});
});

describe("keys and signatures", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("makes an Ed25519 key on first use, stores the private half encrypted, and reuses it", async () => {
		let stored: Record<string, string> | null = null;
		db.attestationKey.findUnique.mockImplementation(async () => stored);
		db.attestationKey.create.mockImplementation(async ({ data }: { data: Record<string, string> }) => {
			stored = data;
			return data;
		});
		const key = await getAttestationKey("db-1");
		expect(key.publicKeyPem).toContain("BEGIN PUBLIC KEY");
		expect(key.privateKeyPem).toContain("BEGIN PRIVATE KEY");
		expect(stored!.privateKeyEncrypted.startsWith("enc:")).toBe(true);
		expect(key.keyId).toBe(keyIdOf(key.publicKeyPem));
		expect(key.keyId).toHaveLength(16);

		const again = await getAttestationKey("db-1");
		expect(again.keyId).toBe(key.keyId);
		expect(db.attestationKey.create).toHaveBeenCalledTimes(1);

		const payload = canonicalJson({ hello: "world" });
		const signature = signPayload(key.privateKeyPem, payload);
		expect(verifyPayload(key.publicKeyPem, payload, signature)).toBe(true);
		expect(verifyPayload(key.publicKeyPem, payload + " ", signature)).toBe(false);
		expect(verifyPayload(key.publicKeyPem, payload, "bm90IGEgc2ln")).toBe(false);
	});

	it("prepares a row whose signature verifies against the canonical payload", async () => {
		let stored: Record<string, string> | null = null;
		db.attestationKey.findUnique.mockImplementation(async () => stored);
		db.attestationKey.create.mockImplementation(async ({ data }: { data: Record<string, string> }) => {
			stored = data;
			return data;
		});
		const key = await getAttestationKey("db-1");
		const attestation = buildAttestation({ repoKey: "github.com/acme/app", sha: "abc", committedAt: "2026-09-22T10:00:00Z", author: "jo", files: [], sessions: [], vendors: [], models: [], ledgerWindowDays: 30, keyId: key.keyId });
		const row = attestationRow("db-1", key, attestation);
		expect(row).toMatchObject({ database_config_id: "db-1", repo_key: "github.com/acme/app", commit_sha: "abc", key_id: key.keyId, committed_at: "2026-09-22 10:00:00.000", added_lines: 0, agent_lines: 0 });
		expect(verifyPayload(key.publicKeyPem, String(row.payload), String(row.signature))).toBe(true);
	});

	it("reads one commit's statement by a prefix of its sha, scoped to the tenant", async () => {
		collector.mockResolvedValue({ err: null, data: [{ repo_key: "github.com/acme/app", commit_sha: "abc1234", payload: "{}", signature: "s", key_id: "k" }] });
		const row = await readAttestation("db-1", "ABC12", "github.com/acme/app");
		expect(row?.commit_sha).toBe("abc1234");
		const query = collector.mock.calls[0][0].query as string;
		expect(query).toContain("database_config_id = 'db-1'");
		expect(query).toContain("startsWith(lower(commit_sha), 'abc12')");
		expect(query).toContain("repo_key = 'github.com/acme/app'");
		expect(await readAttestation("db-1", "not a sha")).toBeNull();
	});

	it("lists a window's statements without naming the text column after the one it filters on", async () => {
		// Aliased as committed_at, toString(committed_at) replaced the column in
		// WHERE, and ClickHouse refused String >= DateTime64: every list was a 500.
		collector.mockResolvedValue({ err: null, data: [{ repo_key: "r", commit_sha: "abc", committed_at_text: "2026-10-01 10:00:00.000", key_id: "k", added_lines: 1, agent_lines: 1, sessions: 1 }] });
		const rows = await listAttestations("db-1", { since: new Date("2026-09-12T00:00:00Z"), until: new Date("2026-10-12T00:00:00Z") });
		const query = collector.mock.calls.at(-1)![0].query as string;
		expect(query).not.toMatch(/\)\s+AS committed_at\b/);
		expect(query).toMatch(/WHERE[\s\S]*committed_at >= parseDateTime64BestEffort/);
		expect(rows[0]).toEqual(expect.objectContaining({ commit_sha: "abc", committed_at: "2026-10-01 10:00:00.000" }));
		expect(rows[0]).not.toHaveProperty("committed_at_text");
	});
});
