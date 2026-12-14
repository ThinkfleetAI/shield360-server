import "server-only";

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, openSync, readSync } from "node:fs";
import { Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";

// Export archives encrypted at rest on local disk.
//
// AES-256-GCM over 64 KiB chunks, each sealed on its own, so an archive of any
// size is encrypted and decrypted as a stream and every chunk is
// authenticated before a byte of it is handed on. The nonce is the chunk's
// number plus a flag on the last chunk, so chunks cannot be reordered,
// dropped or the archive cut short without decryption failing.
//
//   "S360EXP1" (8 bytes) | salt (16 bytes) | chunk records…
//   chunk record = ciphertext (≤ 64 KiB) | GCM tag (16 bytes)
//
// The key is derived per archive (HKDF-SHA256, the archive's random salt)
// from EXPORT_ENCRYPTION_KEY, or else the secret vault values are encrypted
// with (SHIELD360_VAULT_ENCRYPTION_KEY, then NEXTAUTH_SECRET; utils/crypto.ts).
// The derivation is labelled for archives, so the vault's key is never used
// directly. Rotating the secret makes archives already built unreadable; they
// expire within seven days anyway.

export const ARCHIVE_MAGIC = Buffer.from("S360EXP1", "ascii");
const SALT_BYTES = 16;
const HEADER_BYTES = ARCHIVE_MAGIC.length + SALT_BYTES;
export const ARCHIVE_CHUNK_BYTES = 64 * 1024;
const TAG_BYTES = 16;
const RECORD_BYTES = ARCHIVE_CHUNK_BYTES + TAG_BYTES;
const INFO = Buffer.from("shield360-export-archive-v1", "ascii");

/** The secret archive keys are derived from. Throws when none is configured. */
export function archiveSecret(env: Record<string, string | undefined> = process.env): string {
	const secret = env.EXPORT_ENCRYPTION_KEY || env.SHIELD360_VAULT_ENCRYPTION_KEY || env.NEXTAUTH_SECRET;
	if (!secret) {
		throw new Error("No export encryption key: set EXPORT_ENCRYPTION_KEY, SHIELD360_VAULT_ENCRYPTION_KEY or NEXTAUTH_SECRET");
	}
	return secret;
}

function deriveKey(secret: string, salt: Buffer): Buffer {
	return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), salt, INFO, 32));
}

function nonce(counter: number, final: boolean): Buffer {
	const n = Buffer.alloc(12, 0);
	n.writeBigUInt64BE(BigInt(counter), 3);
	n[11] = final ? 1 : 0;
	return n;
}

/** A stream turning an archive's bytes into the encrypted format above. */
export function createArchiveEncryptStream(secret: string = archiveSecret()): Transform {
	const salt = randomBytes(SALT_BYTES);
	const key = deriveKey(secret, salt);
	let pending = Buffer.alloc(0);
	let counter = 0;
	let headerSent = false;

	const seal = (chunk: Buffer, final: boolean): Buffer => {
		const cipher = createCipheriv("aes-256-gcm", key, nonce(counter, final));
		counter += 1;
		return Buffer.concat([cipher.update(chunk), cipher.final(), cipher.getAuthTag()]);
	};
	const header = (stream: Transform) => {
		if (headerSent) return;
		headerSent = true;
		stream.push(Buffer.concat([ARCHIVE_MAGIC, salt]));
	};

	return new Transform({
		transform(this: Transform, data: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
			header(this);
			pending = pending.length ? Buffer.concat([pending, data]) : Buffer.from(data);
			// The last chunk is sealed as final in flush, so hold one back.
			while (pending.length > ARCHIVE_CHUNK_BYTES) {
				this.push(seal(pending.subarray(0, ARCHIVE_CHUNK_BYTES), false));
				pending = pending.subarray(ARCHIVE_CHUNK_BYTES);
			}
			callback();
		},
		flush(this: Transform, callback: TransformCallback) {
			header(this);
			this.push(seal(pending, true));
			pending = Buffer.alloc(0);
			callback();
		},
	});
}

/** A stream turning an encrypted archive back into its bytes. Fails on any tampering or a wrong key. */
export function createArchiveDecryptStream(secret: string = archiveSecret()): Transform {
	let pending = Buffer.alloc(0);
	let key: Buffer | null = null;
	let counter = 0;

	const open = (record: Buffer, final: boolean): Buffer => {
		if (record.length < TAG_BYTES) throw new Error("Encrypted archive is truncated");
		const decipher = createDecipheriv("aes-256-gcm", key as Buffer, nonce(counter, final));
		counter += 1;
		decipher.setAuthTag(record.subarray(record.length - TAG_BYTES));
		return Buffer.concat([decipher.update(record.subarray(0, record.length - TAG_BYTES)), decipher.final()]);
	};

	return new Transform({
		transform(this: Transform, data: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
			try {
				pending = pending.length ? Buffer.concat([pending, data]) : Buffer.from(data);
				if (!key) {
					if (pending.length < HEADER_BYTES) return callback();
					if (!pending.subarray(0, ARCHIVE_MAGIC.length).equals(ARCHIVE_MAGIC)) {
						throw new Error("Not an encrypted export archive");
					}
					key = deriveKey(secret, pending.subarray(ARCHIVE_MAGIC.length, HEADER_BYTES));
					pending = pending.subarray(HEADER_BYTES);
				}
				while (pending.length > RECORD_BYTES) {
					this.push(open(pending.subarray(0, RECORD_BYTES), false));
					pending = pending.subarray(RECORD_BYTES);
				}
				callback();
			} catch (err) {
				callback(err as Error);
			}
		},
		flush(this: Transform, callback: TransformCallback) {
			try {
				if (!key) throw new Error("Not an encrypted export archive");
				this.push(open(pending, true));
				callback();
			} catch (err) {
				callback(err as Error);
			}
		},
	});
}

/** Encrypts `source` into `destination`. */
export async function encryptFile(source: string, destination: string, secret?: string): Promise<void> {
	await pipeline(createReadStream(source), createArchiveEncryptStream(secret), createWriteStream(destination));
}

/** Whether a file on disk is in the encrypted format (archives built before encryption are not). */
export function isEncryptedArchiveFile(file: string): boolean {
	const fd = openSync(file, "r");
	try {
		const head = Buffer.alloc(ARCHIVE_MAGIC.length);
		const read = readSync(fd, head, 0, head.length, 0);
		return read === head.length && head.equals(ARCHIVE_MAGIC);
	} finally {
		closeSync(fd);
	}
}
