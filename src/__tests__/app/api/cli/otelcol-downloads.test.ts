/**
 * @jest-environment node
 *
 * SHIELD: one-line server install — the collector downloads: only the listed
 * files, each with the version and sha256 the CLI checks, and nothing outside
 * the dist directory.
 */
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const dir = mkdtempSync(join(tmpdir(), "otelcol-dist-"));
writeFileSync(join(dir, "shield360-otelcol-linux-amd64.gz"), "gzbytes");
writeFileSync(join(dir, "VERSION"), "sha-abc\n");
writeFileSync(join(dir, "SHA256SUMS"), `${"b".repeat(64)}  shield360-otelcol-linux-amd64.gz\n`);
process.env.SHIELD360_OTELCOL_DIST_DIR = dir;

import { GET as TARGETS } from "@/app/api/cli/otelcol/targets/route";
import { GET as DOWNLOAD } from "@/app/api/cli/otelcol/download/[target]/route";

it("lists what this server ships, with its version and sha256", async () => {
	const body = await (await TARGETS()).json();
	expect(body).toEqual([
		{ os: "linux", arch: "amd64", file: "shield360-otelcol-linux-amd64.gz", label: "Linux (x86-64)", size: 7, url: "/api/cli/otelcol/download/shield360-otelcol-linux-amd64.gz", version: "sha-abc", sha256: "b".repeat(64) },
	]);
});

it("serves a listed file, and 404s an unknown, unbuilt or traversing name", async () => {
	const ok = await DOWNLOAD(new Request("http://x"), { params: Promise.resolve({ target: "shield360-otelcol-linux-amd64.gz" }) });
	expect(ok.status).toBe(200);
	expect(ok.headers.get("Content-Length")).toBe("7");
	expect(ok.headers.get("Content-Disposition")).toBe('attachment; filename="shield360-otelcol-linux-amd64.gz"');
	for (const target of ["shield360-otelcol-linux-arm64.gz", "../VERSION", "VERSION"]) {
		expect((await DOWNLOAD(new Request("http://x"), { params: Promise.resolve({ target }) })).status).toBe(404);
	}
});
