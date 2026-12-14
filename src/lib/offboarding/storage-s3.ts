import "server-only";

import { Transform } from "node:stream";

import { DeleteObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

// Export archives in S3, for deployments with more than one web replica.
//
//   EXPORT_STORAGE=s3
//   EXPORT_S3_BUCKET   the bucket (required)
//   EXPORT_S3_PREFIX   a folder inside it, e.g. "exports/" (optional)
//   EXPORT_S3_REGION   defaults to AWS_REGION
//   EXPORT_S3_KMS_KEY_ID  a KMS key for SSE-KMS (optional; SSE-S3 otherwise)
//
// Every object is written with server-side encryption, so an archive is
// encrypted at rest even in a bucket without default encryption.
//
// Credentials come from the SDK's default chain: on EKS, the pod's service
// account role (IRSA), so no key is configured or stored anywhere.
//
// An archive is streamed into a multipart upload as it is written, so neither
// memory nor local disk ever holds the whole of it: memory holds at most
// QUEUE_SIZE parts. A download is a redirect to a URL signed for five
// minutes, issued only after the route has authorised and audited it.
// Objects are deleted when their export expires, and the bucket's lifecycle
// rule removes anything that is missed (docs/runbooks/export-storage.md).

export const PRESIGN_SECONDS = 300;
const MIN_PART_BYTES = 16 * 1024 ** 2;
/** S3 allows 10,000 parts; stay well inside it. */
const MAX_PARTS = 9_000;
const QUEUE_SIZE = 2;

export type S3Settings = { bucket: string; prefix: string; region: string; kmsKeyId?: string };

export function s3Settings(env: Record<string, string | undefined> = process.env): S3Settings {
	const bucket = (env.EXPORT_S3_BUCKET || "").trim();
	if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
		throw new Error("EXPORT_STORAGE=s3 needs EXPORT_S3_BUCKET set to a valid bucket name");
	}
	let prefix = (env.EXPORT_S3_PREFIX || "").trim().replace(/^\/+/, "");
	if (prefix && !prefix.endsWith("/")) prefix += "/";
	if (!/^[A-Za-z0-9._/-]*$/.test(prefix) || prefix.includes("..") || prefix.includes("//")) {
		throw new Error("EXPORT_S3_PREFIX may contain only letters, digits, '.', '_', '-' and '/'");
	}
	const region = (env.EXPORT_S3_REGION || env.AWS_REGION || env.AWS_DEFAULT_REGION || "").trim();
	if (!region) throw new Error("EXPORT_STORAGE=s3 needs EXPORT_S3_REGION or AWS_REGION");
	const kmsKeyId = (env.EXPORT_S3_KMS_KEY_ID || "").trim();
	return kmsKeyId ? { bucket, prefix, region, kmsKeyId } : { bucket, prefix, region };
}

const clients = new Map<string, S3Client>();

export function s3Client(region: string): S3Client {
	let client = clients.get(region);
	if (!client) {
		client = new S3Client({ region });
		clients.set(region, client);
	}
	return client;
}

/** For tests: forget cached clients so the next call builds a fresh one. */
export function resetS3Clients() {
	clients.clear();
}

export function objectKey(settings: S3Settings, key: string): string {
	return `${settings.prefix}${key}`;
}

/** Large enough that the biggest allowed export fits inside S3's part limit. */
export function partSizeFor(maxBytes: number): number {
	return Math.max(MIN_PART_BYTES, Math.ceil(maxBytes / MAX_PARTS));
}

export type S3ArchiveSink = {
	/** Where the archive's bytes are written. */
	stream: Transform;
	/** Waits for the upload to complete; the archive's size in bytes. */
	commit(): Promise<number>;
	/** Stops the upload; the parts already sent are discarded. */
	abort(): Promise<void>;
};

export function openS3Archive(key: string, maxBytes: number, settings = s3Settings()): S3ArchiveSink {
	let size = 0;
	const stream = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			size += chunk.length;
			callback(null, chunk);
		},
	});
	const upload = new Upload({
		client: s3Client(settings.region),
		params: {
			Bucket: settings.bucket,
			Key: objectKey(settings, key),
			Body: stream,
			ContentType: "application/gzip",
			...(settings.kmsKeyId
				? { ServerSideEncryption: "aws:kms" as const, SSEKMSKeyId: settings.kmsKeyId }
				: { ServerSideEncryption: "AES256" as const }),
		},
		partSize: partSizeFor(maxBytes),
		queueSize: QUEUE_SIZE,
		// A failed upload aborts its multipart upload rather than leaving parts
		// behind; the bucket's lifecycle rule clears anything that still slips.
		leavePartsOnError: false,
	});
	const done = upload.done();
	// If the upload fails, stop the archive being written into it: destroying
	// the stream ends the pipeline feeding it, so no writer waits forever.
	done.catch((err: unknown) => stream.destroy(err instanceof Error ? err : new Error(String(err))));

	return {
		stream,
		async commit() {
			await done;
			return size;
		},
		async abort() {
			stream.destroy();
			await upload.abort().catch(() => undefined);
			await done.catch(() => undefined);
		},
	};
}

/** A URL for the archive, valid for PRESIGN_SECONDS. */
export async function presignedDownload(key: string, filename: string, settings = s3Settings()): Promise<string> {
	return getSignedUrl(
		s3Client(settings.region),
		new GetObjectCommand({
			Bucket: settings.bucket,
			Key: objectKey(settings, key),
			ResponseContentType: "application/gzip",
			ResponseContentDisposition: `attachment; filename="${filename}"`,
			ResponseCacheControl: "no-store",
		}),
		{ expiresIn: PRESIGN_SECONDS }
	);
}

export async function deleteS3Archive(key: string, settings = s3Settings()): Promise<void> {
	await s3Client(settings.region).send(new DeleteObjectCommand({ Bucket: settings.bucket, Key: objectKey(settings, key) }));
}
