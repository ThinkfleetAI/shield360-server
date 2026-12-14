/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

import { randomBytes } from "crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { buffer } from "stream/consumers";
import {
	ARCHIVE_CHUNK_BYTES,
	ARCHIVE_MAGIC,
	archiveSecret,
	createArchiveDecryptStream,
	createArchiveEncryptStream,
	encryptFile,
	isEncryptedArchiveFile,
} from "@/lib/offboarding/archive-crypto";

const SECRET = "test-secret-one";

async function encrypt(data: Buffer, secret = SECRET, pieces = 7): Promise<Buffer> {
	const parts: Buffer[] = [];
	const step = Math.max(1, Math.ceil(data.length / pieces));
	for (let i = 0; i < data.length; i += step) parts.push(data.subarray(i, i + step));
	return buffer(Readable.from(parts).pipe(createArchiveEncryptStream(secret)));
}

async function decrypt(data: Buffer, secret = SECRET): Promise<Buffer> {
	const parts: Buffer[] = [];
	for (let i = 0; i < data.length; i += 10_000) parts.push(data.subarray(i, i + 10_000));
	return new Promise((resolve, reject) => {
		const out = Readable.from(parts).pipe(createArchiveDecryptStream(secret));
		const chunks: Buffer[] = [];
		out.on("data", (c: Buffer) => chunks.push(c));
		out.on("end", () => resolve(Buffer.concat(chunks)));
		out.on("error", reject);
	});
}

describe("export archive encryption", () => {
	it.each([0, 1, ARCHIVE_CHUNK_BYTES - 1, ARCHIVE_CHUNK_BYTES, ARCHIVE_CHUNK_BYTES + 1, 3 * ARCHIVE_CHUNK_BYTES + 77])(
		"round-trips %d bytes",
		async (size) => {
			const plain = randomBytes(size);
			const sealed = await encrypt(plain);
			expect(sealed.subarray(0, ARCHIVE_MAGIC.length).equals(ARCHIVE_MAGIC)).toBe(true);
			if (size > 32) expect(sealed.includes(plain.subarray(0, 32))).toBe(false);
			expect((await decrypt(sealed)).equals(plain)).toBe(true);
		}
	);

	it("fails with the wrong key", async () => {
		const sealed = await encrypt(Buffer.from("hello archive"));
		await expect(decrypt(sealed, "another-secret")).rejects.toThrow();
	});

	it("fails when the archive is tampered with, cut short or reordered", async () => {
		const plain = randomBytes(2 * ARCHIVE_CHUNK_BYTES + 10);
		const sealed = await encrypt(plain);
		const flipped = Buffer.from(sealed);
		flipped[40] ^= 1;
		await expect(decrypt(flipped)).rejects.toThrow();
		// Dropping the final chunk leaves a non-final chunk last.
		const record = ARCHIVE_CHUNK_BYTES + 16;
		await expect(decrypt(sealed.subarray(0, 24 + 2 * record))).rejects.toThrow();
		const swapped = Buffer.concat([
			sealed.subarray(0, 24),
			sealed.subarray(24 + record, 24 + 2 * record),
			sealed.subarray(24, 24 + record),
			sealed.subarray(24 + 2 * record),
		]);
		await expect(decrypt(swapped)).rejects.toThrow();
	});

	it("refuses something that is not an encrypted archive", async () => {
		await expect(decrypt(Buffer.from("plain old gzip bytes here, not ours"))).rejects.toThrow(/Not an encrypted/);
	});

	it("encrypts a file on disk and recognizes it", async () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "s360-crypt-"));
		const src = path.join(dir, "a.tar.gz");
		const dst = path.join(dir, "a.enc");
		writeFileSync(src, "archive bytes");
		await encryptFile(src, dst, SECRET);
		expect(isEncryptedArchiveFile(dst)).toBe(true);
		expect(isEncryptedArchiveFile(src)).toBe(false);
		expect((await decrypt(readFileSync(dst))).toString()).toBe("archive bytes");
	});

	it("takes its key from EXPORT_ENCRYPTION_KEY, then the vault's secret", () => {
		expect(archiveSecret({ EXPORT_ENCRYPTION_KEY: "e", SHIELD360_VAULT_ENCRYPTION_KEY: "v", NEXTAUTH_SECRET: "n" })).toBe("e");
		expect(archiveSecret({ SHIELD360_VAULT_ENCRYPTION_KEY: "v", NEXTAUTH_SECRET: "n" })).toBe("v");
		expect(archiveSecret({ NEXTAUTH_SECRET: "n" })).toBe("n");
		expect(() => archiveSecret({})).toThrow(/EXPORT_ENCRYPTION_KEY/);
	});
});
