import "server-only";

import { createReadStream, createWriteStream, statSync } from "node:fs";
import { pipeline } from "node:stream";
import { createGzip, type Gzip } from "node:zlib";

// A .tar.gz written one entry at a time.
//
// Tar rather than zip because it needs nothing beyond Node: a 512-byte header
// per entry, the bytes, padding to the next 512. Each entry is streamed from
// a file already on disk, so the archive is never held in memory however big
// the organisation's data is. Every archive tool on every platform opens it.
// The compressed bytes go to a file or to any writable stream, such as an S3
// upload (storage-s3.ts).

const BLOCK = 512;

function octal(value: number, length: number): string {
	return value.toString(8).padStart(length - 1, "0") + "\0";
}

export function tarHeader(name: string, size: number, mtime: Date): Buffer {
	const header = Buffer.alloc(BLOCK, 0);
	let entryName = name;
	let prefix = "";
	if (Buffer.byteLength(entryName) > 100) {
		// USTAR splits a long path at a slash into a 155-byte prefix and a
		// 100-byte name.
		const cut = entryName.lastIndexOf("/", 155);
		if (cut <= 0 || Buffer.byteLength(entryName.slice(cut + 1)) > 100) {
			throw new Error(`Archive entry name too long: ${name}`);
		}
		prefix = entryName.slice(0, cut);
		entryName = entryName.slice(cut + 1);
	}
	header.write(entryName, 0, 100, "utf8");
	header.write(octal(0o644, 8), 100, 8, "ascii");
	header.write(octal(0, 8), 108, 8, "ascii");
	header.write(octal(0, 8), 116, 8, "ascii");
	header.write(octal(size, 12), 124, 12, "ascii");
	header.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 12, "ascii");
	header.write("        ", 148, 8, "ascii");
	header.write("0", 156, 1, "ascii");
	header.write("ustar\0", 257, 6, "ascii");
	header.write("00", 263, 2, "ascii");
	header.write(prefix, 345, 155, "utf8");
	let sum = 0;
	for (let i = 0; i < BLOCK; i++) sum += header[i];
	header.write(octal(sum, 7) + " ", 148, 8, "ascii");
	return header;
}

export class TarGzWriter {
	private gzip: Gzip;
	private out: NodeJS.WritableStream;
	private done: Promise<void>;
	private failure: Error | null = null;

	constructor(target: string | NodeJS.WritableStream) {
		this.gzip = createGzip();
		this.out = typeof target === "string" ? createWriteStream(target) : target;
		// pipeline, not pipe: if the destination fails (a full disk, a failed
		// upload) the gzip stream is destroyed too, and a write waiting for it
		// to drain is released instead of waiting forever.
		this.done = new Promise((resolve, reject) => {
			pipeline(this.gzip, this.out, (err) => {
				if (err) {
					this.failure = err;
					reject(err);
				} else resolve();
			});
		});
		// Awaited by finish(); an aborted archive's errors are expected and
		// must not surface as an unhandled rejection.
		this.done.catch(() => undefined);
	}

	private write(chunk: Buffer): Promise<void> {
		if (this.failure || this.gzip.destroyed) return Promise.reject(this.failure ?? new Error("Archive closed"));
		return new Promise((resolve, reject) => {
			if (this.gzip.write(chunk)) {
				resolve();
				return;
			}
			const onDrain = () => {
				cleanup();
				resolve();
			};
			const onClose = () => {
				cleanup();
				reject(this.failure ?? new Error("Archive closed"));
			};
			const cleanup = () => {
				this.gzip.off("drain", onDrain);
				this.gzip.off("close", onClose);
			};
			this.gzip.once("drain", onDrain);
			this.gzip.once("close", onClose);
		});
	}

	async addBuffer(name: string, content: Buffer | string, mtime = new Date()): Promise<void> {
		const data = typeof content === "string" ? Buffer.from(content, "utf8") : content;
		await this.write(tarHeader(name, data.length, mtime));
		await this.write(data);
		await this.pad(data.length);
	}

	async addFile(name: string, file: string, mtime = new Date()): Promise<void> {
		const size = statSync(file).size;
		await this.write(tarHeader(name, size, mtime));
		for await (const chunk of createReadStream(file)) {
			await this.write(chunk as Buffer);
		}
		await this.pad(size);
	}

	private async pad(size: number) {
		const rest = size % BLOCK;
		if (rest) await this.write(Buffer.alloc(BLOCK - rest, 0));
	}

	/** Two empty blocks end a tar archive. */
	async finish(): Promise<void> {
		await this.write(Buffer.alloc(BLOCK * 2, 0));
		this.gzip.end();
		await this.done;
	}

	abort() {
		// Destroying the gzip stream tears down the pipeline, destination too.
		this.gzip.destroy();
	}
}
