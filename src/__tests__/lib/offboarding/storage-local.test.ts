/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

import { mkdtempSync, readFileSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { buffer } from "stream/consumers";
import { ARCHIVE_MAGIC } from "@/lib/offboarding/archive-crypto";
import { archiveDownload, openArchive } from "@/lib/offboarding/storage";

const DIR = mkdtempSync(path.join(os.tmpdir(), "s360-local-"));
const ID = "clocalarchive12345";

beforeAll(() => {
	process.env.EXPORT_STORAGE_DIR = DIR;
	process.env.EXPORT_ENCRYPTION_KEY = "local-test-key";
	delete process.env.EXPORT_STORAGE;
});

describe("local export storage", () => {
	it("keeps the archive encrypted at rest and hands back its bytes on download", async () => {
		const sink = openArchive(ID);
		writeFileSync(sink.target as string, "the archive bytes");
		const { key, size } = await sink.commit();
		expect(size).toBe("the archive bytes".length);
		const onDisk = readFileSync(path.join(DIR, key));
		expect(onDisk.subarray(0, ARCHIVE_MAGIC.length).equals(ARCHIVE_MAGIC)).toBe(true);
		expect(onDisk.toString("latin1")).not.toContain("the archive bytes");

		const found = await archiveDownload(key, "f.tar.gz");
		expect(found?.kind).toBe("file");
		if (found?.kind !== "file") return;
		expect((await buffer(found.open())).toString()).toBe("the archive bytes");
	});

	it("still serves an archive built before encryption, until it expires", async () => {
		const key = "colderarchive12345.tar.gz";
		writeFileSync(path.join(DIR, key), "legacy bytes");
		const found = await archiveDownload(key, "f.tar.gz");
		if (found?.kind !== "file") throw new Error("expected a file");
		expect((await buffer(found.open())).toString()).toBe("legacy bytes");
	});
});
