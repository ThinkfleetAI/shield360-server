import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "crypto";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { connectorDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { TENANT_COLUMN, isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { escape } from "@/lib/platform/coding-agents/query-builders";
import { AI_CODE_ATTESTATIONS_TABLE } from "./tables";

// Provenance attestations.
//
// Buyers in regulated industries are starting to ask what share of the code
// in production a machine wrote, and who reviewed it. The walk already knows,
// per commit and per file, which added lines carry an agent's fingerprint.
// This writes that down as a signed statement: one JSON document per commit,
// canonical so it can be reproduced, signed with a per-tenant Ed25519 key
// whose public half anyone can fetch, so an auditor can verify a statement
// without trusting the server that made it. The statement names sessions,
// vendors and models, never a line of code.

export const ATTESTATION_TYPE = "https://shield360.ai/attestation/ai-code/v1";

export type AttestationFile = {
	path: string;
	/** Added lines that could be fingerprinted (trivial lines are not). */
	addedLines: number;
	/** Of those, lines whose fingerprint an agent produced. */
	agentLines: number;
};

export type Attestation = {
	type: string;
	repository: string;
	commit: { sha: string; committedAt: string; author: string };
	summary: { addedLines: number; agentLines: number; agentShare: number | null; files: number; sessions: number };
	agents: { vendors: string[]; models: string[]; sessions: string[] };
	files: AttestationFile[];
	method: { fingerprint: string; ledgerWindowDays: number };
	issuedAt: string;
	issuer: { keyId: string };
};

/** JSON with keys in a fixed order, so the same facts always sign the same bytes. */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

export function buildAttestation(input: {
	repoKey: string;
	sha: string;
	committedAt: string;
	author: string;
	files: AttestationFile[];
	sessions: string[];
	vendors: string[];
	models: string[];
	ledgerWindowDays: number;
	keyId: string;
	issuedAt?: Date;
}): Attestation {
	const files = [...input.files].sort((a, b) => (a.path < b.path ? -1 : 1));
	const addedLines = files.reduce((sum, f) => sum + f.addedLines, 0);
	const agentLines = files.reduce((sum, f) => sum + f.agentLines, 0);
	return {
		type: ATTESTATION_TYPE,
		repository: input.repoKey,
		commit: { sha: input.sha, committedAt: input.committedAt, author: input.author },
		summary: { addedLines, agentLines, agentShare: addedLines > 0 ? Math.round((agentLines / addedLines) * 10000) / 10000 : null, files: files.length, sessions: input.sessions.length },
		agents: { vendors: [...input.vendors].sort(), models: [...input.models].sort(), sessions: [...input.sessions].sort() },
		files,
		method: { fingerprint: "sha256-16/ws/v1", ledgerWindowDays: input.ledgerWindowDays },
		issuedAt: (input.issuedAt || new Date()).toISOString(),
		issuer: { keyId: input.keyId },
	};
}

export function signPayload(privateKeyPem: string, payload: string): string {
	return sign(null, Buffer.from(payload, "utf8"), createPrivateKey(privateKeyPem)).toString("base64");
}

export function verifyPayload(publicKeyPem: string, payload: string, signature: string): boolean {
	try {
		return verify(null, Buffer.from(payload, "utf8"), createPublicKey(publicKeyPem), Buffer.from(signature, "base64"));
	} catch {
		return false;
	}
}

/** A short, stable name for a public key: the first 16 hex of its SHA-256. */
export function keyIdOf(publicKeyPem: string): string {
	return createHash("sha256").update(publicKeyPem).digest("hex").slice(0, 16);
}

export type AttestationKey = { keyId: string; publicKeyPem: string; privateKeyPem: string };

/**
 * The tenant's signing key: made on first use, the private half kept
 * encrypted, the public half handed to anyone who asks. Two callers racing
 * to make it both end up with whichever was saved first.
 */
export async function getAttestationKey(tenantId: string): Promise<AttestationKey> {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	const read = () => prisma.attestationKey.findUnique({ where: { databaseConfigId: tenantId } });
	let row = await read();
	if (!row) {
		const { publicKey, privateKey } = generateKeyPairSync("ed25519");
		const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
		const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
		await prisma.attestationKey
			.create({ data: { databaseConfigId: tenantId, keyId: keyIdOf(publicKeyPem), publicKeyPem, privateKeyEncrypted: encryptValue(privateKeyPem) } })
			.catch(() => undefined);
		row = await read();
	}
	if (!row) throw new Error("No attestation key could be made.");
	return { keyId: row.keyId, publicKeyPem: row.publicKeyPem, privateKeyPem: decryptValue(row.privateKeyEncrypted) };
}

export type AttestationRow = {
	repo_key: string;
	commit_sha: string;
	committed_at: string;
	key_id: string;
	payload: string;
	signature: string;
	added_lines: number;
	agent_lines: number;
	sessions: number;
};

function chTime(value: Date): string {
	return value.toISOString().slice(0, 23).replace("T", " ");
}

/** Signs and prepares one commit's attestation as a table row. */
export function attestationRow(tenantId: string, key: AttestationKey, attestation: Attestation): Record<string, unknown> {
	const payload = canonicalJson(attestation);
	const committed = new Date(attestation.commit.committedAt);
	return {
		[TENANT_COLUMN]: tenantId,
		repo_key: attestation.repository,
		commit_sha: attestation.commit.sha,
		committed_at: chTime(Number.isNaN(committed.getTime()) ? new Date() : committed),
		key_id: key.keyId,
		payload,
		signature: signPayload(key.privateKeyPem, payload),
		added_lines: attestation.summary.addedLines,
		agent_lines: attestation.summary.agentLines,
		sessions: attestation.summary.sessions,
	};
}

export async function writeAttestations(tenantId: string, rows: Array<Record<string, unknown>>): Promise<void> {
	if (!rows.length) return;
	const { err } = await connectorDataCollector({ table: AI_CODE_ATTESTATIONS_TABLE, values: rows, format: "JSONEachRow" }, "insert", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "Could not write attestations.");
}

export async function readAttestation(tenantId: string, sha: string, repoKey?: string): Promise<AttestationRow | null> {
	if (!/^[0-9a-f]{4,40}$/i.test(sha)) return null;
	const filters = [tenantPredicate(tenantId), `startsWith(lower(commit_sha), '${sha.toLowerCase()}')`];
	if (repoKey) filters.push(`repo_key = '${escape(repoKey)}'`);
	const { data, err } = await connectorDataCollector(
		{
			query: `SELECT repo_key, commit_sha, toString(committed_at) AS committed_at_text, key_id, payload, signature, added_lines, agent_lines, sessions
				FROM ${AI_CODE_ATTESTATIONS_TABLE} FINAL WHERE ${filters.join(" AND ")} ORDER BY committed_at DESC LIMIT 1`,
		},
		"query",
		tenantId
	);
	if (err) {
		if (isMissingTable(err)) return null;
		throw new Error(typeof err === "string" ? err : "Could not read the attestation.");
	}
	const rows = (Array.isArray(data) ? data : []).map(withCommittedAt) as AttestationRow[];
	return rows[0] || null;
}

export async function listAttestations(tenantId: string, window: { since: Date; until: Date }, limit = 50): Promise<Array<Omit<AttestationRow, "payload" | "signature">>> {
	const { data, err } = await connectorDataCollector(
		{
			query: `SELECT repo_key, commit_sha, toString(committed_at) AS committed_at_text, key_id, added_lines, agent_lines, sessions
				FROM ${AI_CODE_ATTESTATIONS_TABLE} FINAL
				WHERE ${tenantPredicate(tenantId)} AND committed_at >= parseDateTime64BestEffort('${chTime(window.since)}', 3) AND committed_at <= parseDateTime64BestEffort('${chTime(window.until)}', 3)
				ORDER BY committed_at DESC LIMIT ${Math.max(1, Math.min(limit, 500))}`,
		},
		"query",
		tenantId
	);
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error(typeof err === "string" ? err : "Could not list attestations.");
	}
	return (Array.isArray(data) ? data : []).map(withCommittedAt) as Array<Omit<AttestationRow, "payload" | "signature">>;
}

// SHIELD: the text form of committed_at is read under its own name. Aliased
// as committed_at it replaced the column in WHERE and ORDER BY, and the
// String-to-DateTime64 comparison failed (ILLEGAL_TYPE_OF_ARGUMENT): every
// read of the attestations failed with a 500.
function withCommittedAt(row: unknown): Record<string, unknown> {
	const { committed_at_text, ...rest } = (row ?? {}) as Record<string, unknown>;
	return { ...rest, committed_at: committed_at_text ?? rest.committed_at ?? "" };
}
