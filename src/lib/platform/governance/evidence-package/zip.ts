import { deflateRawSync } from "node:zlib";

// SHIELD: evidence packages — a ZIP written one entry at a time.
//
// Written here rather than taken from a library because it needs nothing
// beyond Node: a local header, the deflated bytes, and a central directory at
// the end. Every entry's bytes are already known (the manifest hashes them
// before the archive starts), so each local header carries its CRC and sizes
// and no data descriptors are needed. The archive is produced as a stream, an
// entry at a time, so the response starts before the last entry is
// compressed. No ZIP64: an evidence package is bounded far below 4 GiB
// (build.ts), and entries over the limit are refused.

export type ZipEntry = { path: string; data: Uint8Array; modified?: Date };

const MAX_ENTRY = 0xffff_fffe;

let table: Uint32Array | null = null;
function crcTable(): Uint32Array {
	if (table) return table;
	table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
}

export function crc32(data: Uint8Array): number {
	const t = crcTable();
	let crc = 0xffffffff;
	for (let i = 0; i < data.length; i++) crc = t[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

/** MS-DOS date and time, in UTC so every package reads the same everywhere. */
function dosTime(date: Date): { time: number; date: number } {
	const year = Math.max(1980, date.getUTCFullYear());
	return {
		time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
		date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
	};
}

function checkPath(path: string) {
	if (!path || path.length > 200 || path.startsWith("/") || path.includes("\\") || path.split("/").some((s) => s === "" || s === "." || s === "..")) {
		throw new Error(`Invalid archive entry name: ${path}`);
	}
}

type Written = { name: Buffer; crc: number; compressedSize: number; size: number; method: number; time: number; date: number; offset: number };

function localHeader(w: Written): Buffer {
	const header = Buffer.alloc(30);
	header.writeUInt32LE(0x04034b50, 0);
	header.writeUInt16LE(20, 4); // version needed
	header.writeUInt16LE(0x0800, 6); // UTF-8 names
	header.writeUInt16LE(w.method, 8);
	header.writeUInt16LE(w.time, 10);
	header.writeUInt16LE(w.date, 12);
	header.writeUInt32LE(w.crc, 14);
	header.writeUInt32LE(w.compressedSize, 18);
	header.writeUInt32LE(w.size, 22);
	header.writeUInt16LE(w.name.length, 26);
	header.writeUInt16LE(0, 28);
	return Buffer.concat([header, w.name]);
}

function centralHeader(w: Written): Buffer {
	const header = Buffer.alloc(46);
	header.writeUInt32LE(0x02014b50, 0);
	header.writeUInt16LE(0x0314, 4); // made by: Unix, 2.0
	header.writeUInt16LE(20, 6);
	header.writeUInt16LE(0x0800, 8);
	header.writeUInt16LE(w.method, 10);
	header.writeUInt16LE(w.time, 12);
	header.writeUInt16LE(w.date, 14);
	header.writeUInt32LE(w.crc, 16);
	header.writeUInt32LE(w.compressedSize, 20);
	header.writeUInt32LE(w.size, 24);
	header.writeUInt16LE(w.name.length, 28);
	header.writeUInt16LE(0, 30); // extra
	header.writeUInt16LE(0, 32); // comment
	header.writeUInt16LE(0, 34); // disk
	header.writeUInt16LE(0, 36); // internal attributes
	header.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
	header.writeUInt32LE(w.offset, 42);
	return Buffer.concat([header, w.name]);
}

function endOfCentralDirectory(count: number, size: number, offset: number): Buffer {
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(count, 8);
	end.writeUInt16LE(count, 10);
	end.writeUInt32LE(size, 12);
	end.writeUInt32LE(offset, 16);
	return end;
}

/** The archive's chunks, an entry at a time. */
export function* zipChunks(entries: ZipEntry[], now = new Date()): Generator<Buffer> {
	if (entries.length > 0xfffe) throw new Error("Too many archive entries.");
	const seen = new Set<string>();
	const written: Written[] = [];
	let offset = 0;
	for (const entry of entries) {
		checkPath(entry.path);
		if (seen.has(entry.path)) throw new Error(`Duplicate archive entry: ${entry.path}`);
		seen.add(entry.path);
		if (entry.data.length > MAX_ENTRY) throw new Error(`Archive entry too large: ${entry.path}`);
		const deflated = deflateRawSync(entry.data, { level: 9 });
		// Stored when deflating does not help (a signature, a key).
		const stored = deflated.length >= entry.data.length;
		const body = stored ? Buffer.from(entry.data) : deflated;
		const { time, date } = dosTime(entry.modified ?? now);
		const w: Written = {
			name: Buffer.from(entry.path, "utf8"),
			crc: crc32(entry.data),
			compressedSize: body.length,
			size: entry.data.length,
			method: stored ? 0 : 8,
			time,
			date,
			offset,
		};
		const header = localHeader(w);
		yield header;
		yield body;
		offset += header.length + body.length;
		if (offset > MAX_ENTRY) throw new Error("Archive too large.");
		written.push(w);
	}
	const central = Buffer.concat(written.map(centralHeader));
	yield central;
	yield endOfCentralDirectory(written.length, central.length, offset);
}

/** The archive as a byte stream for a Response body. */
export function zipStream(entries: ZipEntry[], now = new Date()): ReadableStream<Uint8Array> {
	const chunks = zipChunks(entries, now);
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			try {
				const next = chunks.next();
				if (next.done) controller.close();
				else controller.enqueue(new Uint8Array(next.value));
			} catch (err) {
				controller.error(err);
			}
		},
	});
}

/** The whole archive in memory, for tests and small callers. */
export function zipBuffer(entries: ZipEntry[], now = new Date()): Buffer {
	return Buffer.concat(Array.from(zipChunks(entries, now)));
}
