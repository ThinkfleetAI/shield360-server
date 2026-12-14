/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

import { randomBytes } from "crypto";
import { gunzipSync } from "zlib";
import {
	AbortMultipartUploadCommand,
	CompleteMultipartUploadCommand,
	CreateMultipartUploadCommand,
	DeleteObjectCommand,
	PutObjectCommand,
	S3Client,
	UploadPartCommand,
} from "@aws-sdk/client-s3";
import { TarGzWriter } from "@/lib/offboarding/archive";
import { archiveDownload, exportBackend, openArchive, removeArchive } from "@/lib/offboarding/storage";
import {
	deleteS3Archive,
	openS3Archive,
	partSizeFor,
	presignedDownload,
	resetS3Clients,
	s3Settings,
} from "@/lib/offboarding/storage-s3";

// A real S3Client and a real multipart Upload, with only the network call
// (S3Client#send) replaced, so what is tested is what S3 would be sent.

const ENV = { ...process.env };
const settings = { bucket: "shield360-exports-test", prefix: "exports/", region: "us-east-2" };
const KEY = "cexports3abc1234567.tar.gz";

type Sent = { name: string; input: Record<string, unknown> };
let sent: Sent[] = [];
let failParts = false;
let send: jest.SpyInstance;

beforeEach(() => {
	process.env = {
		...ENV,
		EXPORT_STORAGE: "s3",
		EXPORT_S3_BUCKET: settings.bucket,
		EXPORT_S3_PREFIX: "exports",
		EXPORT_S3_REGION: settings.region,
		// Only for signing in tests; the default chain reads these first.
		AWS_ACCESS_KEY_ID: "AKIDTESTONLY",
		AWS_SECRET_ACCESS_KEY: "test-only-not-a-secret",
	};
	sent = [];
	failParts = false;
	resetS3Clients();
	send = jest.spyOn(S3Client.prototype, "send").mockImplementation((async (command: { input: Record<string, unknown> }) => {
		const name = command.constructor.name;
		sent.push({ name, input: command.input });
		if (command instanceof CreateMultipartUploadCommand) return { UploadId: "upload-1" };
		if (command instanceof UploadPartCommand) {
			if (failParts) throw new Error("SlowDown");
			return { ETag: `"etag-${command.input.PartNumber}"` };
		}
		return {};
	}) as never);
});
afterEach(() => {
	send.mockRestore();
	process.env = ENV;
});

describe("s3Settings", () => {
	it("needs a valid bucket and a region, and normalizes the prefix", () => {
		expect(s3Settings({ EXPORT_S3_BUCKET: "b-1x", EXPORT_S3_PREFIX: "/exports", AWS_REGION: "us-east-2" })).toEqual({
			bucket: "b-1x",
			prefix: "exports/",
			region: "us-east-2",
		});
		expect(s3Settings({ EXPORT_S3_BUCKET: "b-1x", AWS_REGION: "us-east-2" }).prefix).toBe("");
		expect(() => s3Settings({ AWS_REGION: "us-east-2" })).toThrow(/EXPORT_S3_BUCKET/);
		expect(() => s3Settings({ EXPORT_S3_BUCKET: "Bad_Bucket", AWS_REGION: "us-east-2" })).toThrow(/EXPORT_S3_BUCKET/);
		expect(() => s3Settings({ EXPORT_S3_BUCKET: "b-1x" })).toThrow(/region/i);
		expect(() => s3Settings({ EXPORT_S3_BUCKET: "b-1x", EXPORT_S3_PREFIX: "../x", AWS_REGION: "r" })).toThrow(/PREFIX/);
	});

	it("chooses the backend from EXPORT_STORAGE and refuses an unknown one", () => {
		expect(exportBackend({})).toBe("local");
		expect(exportBackend({ EXPORT_STORAGE: "S3" })).toBe("s3");
		expect(() => exportBackend({ EXPORT_STORAGE: "nfs" })).toThrow(/EXPORT_STORAGE/);
	});

	it("sizes parts so the largest allowed export fits in S3's part limit", () => {
		expect(partSizeFor(1024)).toBe(16 * 1024 ** 2);
		expect(Math.ceil((500 * 1024 ** 3) / partSizeFor(500 * 1024 ** 3))).toBeLessThanOrEqual(9_000);
	});
});

describe("multipart upload", () => {
	it("streams an archive into a multipart upload in bounded parts", async () => {
		const sink = openArchive("cexports3abc1234567");
		expect(typeof sink.target).not.toBe("string");
		const tar = new TarGzWriter(sink.target);
		// Random bytes do not compress, so this is more than one 16 MB part.
		const big = randomBytes(20 * 1024 ** 2);
		await tar.addBuffer("clickhouse/db/otel_traces.ndjson", big);
		await tar.addBuffer("manifest.json", '{"ok":true}');
		await tar.finish();
		const { key, size } = await sink.commit();

		expect(key).toBe(KEY);
		const names = sent.map((s) => s.name);
		expect(names).not.toContain(PutObjectCommand.name);
		expect(names[0]).toBe(CreateMultipartUploadCommand.name);
		expect(names[names.length - 1]).toBe(CompleteMultipartUploadCommand.name);
		expect(sent[0].input).toMatchObject({
			Bucket: settings.bucket,
			Key: `exports/${KEY}`,
			ContentType: "application/gzip",
			// Encrypted at rest whatever the bucket's default.
			ServerSideEncryption: "AES256",
		});

		const parts = sent.filter((s) => s.name === UploadPartCommand.name);
		expect(parts.length).toBe(2);
		expect(parts.map((p) => p.input.PartNumber).sort()).toEqual([1, 2]);
		for (const p of parts) {
			expect(p.input).toMatchObject({ Bucket: settings.bucket, Key: `exports/${KEY}`, UploadId: "upload-1" });
			expect((p.input.Body as Buffer).length).toBeLessThanOrEqual(16 * 1024 ** 2);
		}
		const complete = sent.find((s) => s.name === CompleteMultipartUploadCommand.name)!;
		expect((complete.input.MultipartUpload as { Parts: unknown[] }).Parts).toHaveLength(2);

		// The parts, in order, are the whole archive.
		const ordered = [...parts].sort((a, b) => (a.input.PartNumber as number) - (b.input.PartNumber as number));
		const body = Buffer.concat(ordered.map((p) => Buffer.from(p.input.Body as Uint8Array)));
		expect(body.length).toBe(size);
		const tarBytes = gunzipSync(body);
		expect(tarBytes.subarray(0, 32).toString("utf8")).toContain("clickhouse/db/otel_traces.ndjson");
		expect(tarBytes.subarray(512, 512 + 64).equals(big.subarray(0, 64))).toBe(true);
	}, 30_000);

	it("stops the archive and aborts the multipart upload when a part fails", async () => {
		failParts = true;
		const sink = openS3Archive(KEY, 1024, settings);
		const tar = new TarGzWriter(sink.stream);
		const writing = (async () => {
			await tar.addBuffer("big.bin", randomBytes(40 * 1024 ** 2));
			await tar.finish();
		})();
		// Rejects rather than waiting forever for a stream nobody reads.
		await expect(writing).rejects.toThrow();
		await expect(sink.commit()).rejects.toThrow(/SlowDown/);
		expect(sent.map((s) => s.name)).toContain(AbortMultipartUploadCommand.name);
		expect(sent.find((s) => s.name === AbortMultipartUploadCommand.name)!.input).toMatchObject({
			Bucket: settings.bucket,
			Key: `exports/${KEY}`,
			UploadId: "upload-1",
		});
		expect(sent.map((s) => s.name)).not.toContain(CompleteMultipartUploadCommand.name);
	}, 30_000);

	it("sends a small archive as a single object", async () => {
		const sink = openS3Archive(KEY, 1024, settings);
		const tar = new TarGzWriter(sink.stream);
		await tar.addBuffer("manifest.json", "{}");
		await tar.finish();
		expect(await sink.commit()).toBeGreaterThan(0);
		expect(sent.map((s) => s.name)).toEqual([PutObjectCommand.name]);
		expect(sent[0].input).toMatchObject({ Bucket: settings.bucket, Key: `exports/${KEY}`, ServerSideEncryption: "AES256" });
	});

	it("uses SSE-KMS with the configured key", async () => {
		const kms = { ...settings, kmsKeyId: "arn:aws:kms:us-east-2:111122223333:key/abc" };
		const sink = openS3Archive(KEY, 1024, kms);
		const tar = new TarGzWriter(sink.stream);
		await tar.addBuffer("manifest.json", "{}");
		await tar.finish();
		await sink.commit();
		expect(sent[0].input).toMatchObject({ ServerSideEncryption: "aws:kms", SSEKMSKeyId: kms.kmsKeyId });
	});
});

describe("downloads", () => {
	it("signs a GET for the prefixed key, valid for five minutes, named for the export", async () => {
		const url = new URL(await presignedDownload(KEY, "shield360-organisation-export_2026-09-27_x.tar.gz", settings));
		expect(url.hostname).toBe(`${settings.bucket}.s3.us-east-2.amazonaws.com`);
		expect(url.pathname).toBe(`/exports/${KEY}`);
		expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
		expect(url.searchParams.get("response-content-disposition")).toBe(
			'attachment; filename="shield360-organisation-export_2026-09-27_x.tar.gz"'
		);
		expect(url.searchParams.get("response-content-type")).toBe("application/gzip");
		// Signing is local: nothing is sent to S3.
		expect(send).not.toHaveBeenCalled();
	});

	it("hands out a redirect only for keys this module made", async () => {
		const found = await archiveDownload(KEY, "f.tar.gz");
		expect(found?.kind).toBe("redirect");
		expect(await archiveDownload("../../etc/passwd", "f.tar.gz")).toBeNull();
		expect(await archiveDownload("exports/other.tar.gz", "f.tar.gz")).toBeNull();
	});
});

describe("deletion", () => {
	it("deletes the prefixed object", async () => {
		await deleteS3Archive(KEY, settings);
		expect(sent).toEqual([{ name: DeleteObjectCommand.name, input: { Bucket: settings.bucket, Key: `exports/${KEY}` } }]);
	});

	it("removeArchive deletes from S3, ignores keys it did not make, and surfaces errors", async () => {
		await removeArchive(KEY);
		await removeArchive(null);
		await removeArchive("../../etc/passwd");
		expect(sent).toEqual([{ name: DeleteObjectCommand.name, input: { Bucket: settings.bucket, Key: `exports/${KEY}` } }]);

		send.mockRejectedValueOnce(new Error("AccessDenied"));
		await expect(removeArchive(KEY)).rejects.toThrow("AccessDenied");
	});
});
