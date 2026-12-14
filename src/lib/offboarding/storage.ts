import "server-only";

import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, statfsSync } from "node:fs";
import path from "node:path";
import { pipeline, Transform, type Readable } from "node:stream";

import {
	createArchiveDecryptStream,
	createArchiveEncryptStream,
	encryptFile,
	isEncryptedArchiveFile,
} from "@/lib/offboarding/archive-crypto";
import { deleteS3Archive, openS3Archive, presignedDownload } from "@/lib/offboarding/storage-s3";

// Where finished export archives are kept until they expire.
//
// Two backends, chosen by EXPORT_STORAGE:
//
//   local (default)  a directory on disk, EXPORT_STORAGE_DIR (default
//                    ./data/exports). With more than one web replica it must be
//                    a volume every replica mounts, or a download can land on a
//                    replica that never saw the file.
//   s3               a bucket (storage-s3.ts). What multi-replica deployments
//                    use: every replica reads the same objects.
//
// Local archives are encrypted at rest (archive-crypto.ts) and decrypted as
// they are downloaded; S3 objects are written with server-side encryption
// (storage-s3.ts).
//
// Either way an export is built in scratch space on local disk (the work
// directory below), one table at a time. Archives are named by export id only,
// and a key is always checked against KEY before use, so no stored value can
// point anywhere else.

export type ExportBackend = "local" | "s3";

export function exportBackend(env: Record<string, string | undefined> = process.env): ExportBackend {
	const configured = (env.EXPORT_STORAGE || "local").trim().toLowerCase();
	if (configured === "local" || configured === "s3") return configured;
	// Not a silent fall back to local disk: on a multi-replica deployment that
	// is exactly the failure the setting exists to prevent.
	throw new Error(`Unknown EXPORT_STORAGE "${configured}"; use "local" or "s3"`);
}

// SHIELD: background telemetry query results are stored as `<id>.ndjson.gz`
// (openStreamedResult), streamed straight into storage.
const KEY = /^[a-z0-9]{10,40}\.(tar|ndjson)\.gz$/;

export function exportStorageDir(): string {
	return path.resolve(process.env.EXPORT_STORAGE_DIR || path.join(process.cwd(), "data", "exports"));
}

/** Scratch space for one export while it is built. */
export function workDirFor(exportId: string): string {
	if (!/^[a-z0-9]{10,40}$/.test(exportId)) throw new Error("Invalid export id");
	const dir = path.join(exportStorageDir(), "work", exportId);
	mkdirSync(dir, { recursive: true });
	return dir;
}

export function removeWorkDir(exportId: string) {
	if (!/^[a-z0-9]{10,40}$/.test(exportId)) return;
	rmSync(path.join(exportStorageDir(), "work", exportId), { recursive: true, force: true });
}

export function keyFor(exportId: string): string {
	const key = `${exportId}.tar.gz`;
	if (!KEY.test(key)) throw new Error("Invalid export id");
	return key;
}

/** The archive's path, or null if the key is not one this module made. */
export function pathForKey(key: string | null | undefined): string | null {
	if (!key || !KEY.test(key)) return null;
	const dir = exportStorageDir();
	mkdirSync(dir, { recursive: true });
	const file = path.join(dir, key);
	return path.dirname(file) === dir ? file : null;
}

export function isArchiveKey(key: string | null | undefined): key is string {
	return !!key && KEY.test(key);
}

/** Where runExport writes the archive, and how it is made final. */
export type ArchiveSink = {
	/** A file path for the local backend, a stream for S3. */
	target: string | NodeJS.WritableStream;
	/** Once the archive is complete: store it under its key; its size. */
	commit(): Promise<{ key: string; size: number }>;
	/** Discard a partial archive. */
	abort(): Promise<void>;
};

export function openArchive(exportId: string): ArchiveSink {
	const key = keyFor(exportId);
	if (exportBackend() === "s3") {
		const sink = openS3Archive(key, maxExportBytes());
		return {
			target: sink.stream,
			commit: async () => ({ key, size: await sink.commit() }),
			abort: () => sink.abort(),
		};
	}
	const partial = path.join(workDirFor(exportId), "archive.tar.gz");
	return {
		target: partial,
		async commit() {
			const final = pathForKey(key);
			if (!final) throw new Error("Invalid export key");
			// The size the owner downloads is the archive's, not the ciphertext's.
			const size = statSync(partial).size;
			const sealed = `${partial}.enc`;
			await encryptFile(partial, sealed);
			rmSync(partial, { force: true });
			renameSync(sealed, final);
			return { key, size };
		},
		// The work directory, partial archive and all, is removed by the caller.
		abort: async () => undefined,
	};
}

/** SHIELD: the key a background query's result is stored under. */
export function resultKeyFor(id: string): string {
	const key = `${id}.ndjson.gz`;
	if (!KEY.test(key)) throw new Error("Invalid result id");
	return key;
}

/**
 * SHIELD: a sink a result is streamed into as it is produced, with no
 * plaintext copy on local disk: to S3 as a multipart upload (server-side
 * encrypted), or locally through the archive encryption into a partial file
 * renamed into place on commit. `target` takes the (already compressed)
 * bytes; `commit` returns their size.
 */
export function openStreamedResult(id: string): ArchiveSink & { target: NodeJS.WritableStream } {
	const key = resultKeyFor(id);
	if (exportBackend() === "s3") {
		const sink = openS3Archive(key, maxExportBytes());
		return {
			target: sink.stream,
			commit: async () => ({ key, size: await sink.commit() }),
			abort: () => sink.abort(),
		};
	}
	const final = pathForKey(key);
	if (!final) throw new Error("Invalid result key");
	const partial = `${final}.partial`;
	let size = 0;
	const encrypt = createArchiveEncryptStream();
	const counter = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			size += chunk.length;
			callback(null, chunk);
		},
	});
	const file = createWriteStream(partial);
	const written = new Promise<void>((resolve, reject) => {
		pipeline(counter, encrypt, file, (err) => (err ? reject(err) : resolve()));
	});
	written.catch(() => undefined);
	return {
		target: counter,
		async commit() {
			if (!counter.writableEnded) counter.end();
			await written;
			renameSync(partial, final);
			return { key, size };
		},
		async abort() {
			counter.destroy();
			await written.catch(() => undefined);
			rmSync(partial, { force: true });
		},
	};
}

export type ArchiveDownload =
	| { kind: "file"; file: string; /** The archive's bytes, decrypted. */ open: () => Readable }
	| { kind: "redirect"; url: string };

/** A local archive's bytes: decrypted, or as they are for one built before encryption. */
function openLocalArchive(file: string): Readable {
	const raw = createReadStream(file);
	if (!isEncryptedArchiveFile(file)) return raw;
	return pipeline(raw, createArchiveDecryptStream(), () => undefined);
}

/**
 * How to hand over an archive. Call only after the caller is authorised and
 * the download is audited: for S3 this signs a short-lived URL.
 */
export async function archiveDownload(key: string, filename: string): Promise<ArchiveDownload | null> {
	if (!isArchiveKey(key)) return null;
	if (exportBackend() === "s3") return { kind: "redirect", url: await presignedDownload(key, filename) };
	const file = pathForKey(key);
	return file && existsSync(file) ? { kind: "file", file, open: () => openLocalArchive(file) } : null;
}

/** Deletes an archive. Missing archives are fine; a storage error is thrown. */
export async function removeArchive(key: string | null | undefined): Promise<void> {
	if (!isArchiveKey(key)) return;
	if (exportBackend() === "s3") {
		await deleteS3Archive(key);
		return;
	}
	const file = pathForKey(key);
	if (file) rmSync(file, { force: true });
}

/** Bytes free where archives are written, or null when it cannot be told. */
export function freeBytes(): number | null {
	try {
		const dir = exportStorageDir();
		mkdirSync(dir, { recursive: true });
		const stats = statfsSync(dir);
		return Number(stats.bavail) * Number(stats.bsize);
	} catch {
		return null;
	}
}

/** The most one export may write, in bytes. EXPORT_MAX_BYTES, default 50 GB. */
export function maxExportBytes(): number {
	const configured = Number(process.env.EXPORT_MAX_BYTES);
	return Number.isFinite(configured) && configured > 0 ? configured : 50 * 1024 ** 3;
}
