/**
 * @jest-environment node
 */

// SHIELD: Shield360 Edge downloads — the binaries, their checksums and the
// installers are served by every Shield360 server, so a customer installs
// Edge without access to the source repository.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { GET as targetsGET } from "@/app/api/edge/targets/route";
import { GET as downloadGET } from "@/app/api/edge/download/[target]/route";
import { GET as shGET } from "@/app/api/edge/install-edge.sh/route";
import { GET as ps1GET } from "@/app/api/edge/install-edge.ps1/route";
import { CLI_INSTALLER_DEFAULT_SERVER } from "@/lib/platform/collector/cli-dist";
import { EDGE_TARGETS, edgeInstallerScript, findEdgeTarget } from "@/lib/platform/edge/edge-dist";
import { EDGE_IMAGE } from "@/lib/platform/edge/edge-dist-shared";

// jest runs in src/client; the installers live in deploy/edge.
const SCRIPTS = join(process.cwd(), "..", "..", "deploy", "edge");
const SH = readFileSync(join(SCRIPTS, "install-edge.sh"), "utf8");
const PS1 = readFileSync(join(SCRIPTS, "install-edge.ps1"), "utf8");
const SHA = "a".repeat(64);

let dist: string;

beforeEach(() => {
	dist = mkdtempSync(join(tmpdir(), "edge-dist-"));
	process.env.SHIELD360_EDGE_DIST_DIR = dist;
});

afterEach(() => {
	delete process.env.SHIELD360_EDGE_DIST_DIR;
	rmSync(dist, { recursive: true, force: true });
});

function ship(files: string[], version = "1.4.0") {
	for (const file of files) writeFileSync(join(dist, file), `binary ${file}`);
	writeFileSync(join(dist, "VERSION"), `${version}\n`);
	writeFileSync(join(dist, "SHA256SUMS"), files.map((f) => `${SHA}  ${f}`).join("\n") + "\n");
}

describe("Edge targets", () => {
	it("covers linux, macOS and Windows on amd64 and arm64", () => {
		expect(EDGE_TARGETS.map((t) => `${t.os}/${t.arch}`).sort()).toEqual([
			"darwin/amd64",
			"darwin/arm64",
			"linux/amd64",
			"linux/arm64",
			"windows/amd64",
			"windows/arm64",
		]);
		expect(EDGE_IMAGE).toBe("123456789012.dkr.ecr.us-east-2.amazonaws.com/shield360-selfhosted");
	});

	it("matches download names against the fixed list only", () => {
		expect(findEdgeTarget("shield360-edge-linux-amd64")?.os).toBe("linux");
		for (const name of ["../VERSION", "SHA256SUMS", "shield360-linux-amd64", "shield360-edge-linux-amd64/../x"]) {
			expect(findEdgeTarget(name)).toBeUndefined();
		}
	});

	it("lists only what this deployment ships, with version and sha256", async () => {
		ship(["shield360-edge-linux-amd64", "shield360-edge-windows-arm64.exe"]);
		const res = await targetsGET();
		expect(res.status).toBe(200);
		expect(res.headers.get("cache-control")).toBe("no-store");
		const body = await res.json();
		expect(body).toEqual([
			expect.objectContaining({
				os: "linux",
				arch: "amd64",
				file: "shield360-edge-linux-amd64",
				url: "/api/edge/download/shield360-edge-linux-amd64",
				version: "1.4.0",
				sha256: SHA,
			}),
			expect.objectContaining({ os: "windows", arch: "arm64", file: "shield360-edge-windows-arm64.exe" }),
		]);
	});

	it("leaves the version out for a dev build", async () => {
		ship(["shield360-edge-linux-arm64"], "dev");
		const [entry] = await (await targetsGET()).json();
		expect(entry.version).toBeUndefined();
		expect(entry.sha256).toBe(SHA);
	});
});

describe("GET /api/edge/download/<file>", () => {
	const download = (target: string) => downloadGET(new Request(`http://internal/api/edge/download/${target}`), { params: Promise.resolve({ target }) });

	it("serves a shipped binary as an attachment", async () => {
		ship(["shield360-edge-darwin-arm64"]);
		const res = await download("shield360-edge-darwin-arm64");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/octet-stream");
		expect(res.headers.get("content-disposition")).toBe('attachment; filename="shield360-edge-darwin-arm64"');
		expect(res.headers.get("content-length")).toBe(String("binary shield360-edge-darwin-arm64".length));
	});

	it("answers 404 for an unknown name or a platform not shipped", async () => {
		ship(["shield360-edge-linux-amd64"]);
		expect((await download("VERSION")).status).toBe(404);
		expect((await download("..%2FSHA256SUMS")).status).toBe(404);
		expect((await download("shield360-edge-linux-arm64")).status).toBe(404);
	});
});

describe("GET /api/edge/install-edge.sh and .ps1", () => {
	const req = (path: string, headers: Record<string, string>) => new Request(`http://internal${path}`, { headers });

	it("keeps the default-server lines the route rewrites", () => {
		expect(SH).toContain(`SHIELD360_DEFAULT_URL="${CLI_INSTALLER_DEFAULT_SERVER}"`);
		expect(PS1).toContain(`$DefaultServer = '${CLI_INSTALLER_DEFAULT_SERVER}'`);
		// Both read this server's targets and downloads, and check the sha256.
		for (const script of [SH, PS1]) {
			expect(script).toContain("/api/edge/targets");
			expect(script).toContain("/api/edge/download/");
			expect(script).toMatch(/checksum mismatch/);
		}
	});

	it("serves the shell installer defaulting to the server it was fetched from", async () => {
		const res = await shGET(req("/api/edge/install-edge.sh", { host: "shield360.corp.example:8443", "x-forwarded-proto": "https" }));
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/plain");
		const text = await res.text();
		expect(text).toBe(
			SH.replace(`SHIELD360_DEFAULT_URL="${CLI_INSTALLER_DEFAULT_SERVER}"`, 'SHIELD360_DEFAULT_URL="https://shield360.corp.example:8443"')
		);
	});

	it("serves the PowerShell installer defaulting to the server it was fetched from", async () => {
		const res = await ps1GET(req("/api/edge/install-edge.ps1", { host: "edge.example.com", "x-forwarded-proto": "https" }));
		expect(res.status).toBe(200);
		expect(await res.text()).toContain("$DefaultServer = 'https://edge.example.com'");
	});

	it("never writes an unsafe origin into a script", async () => {
		const res = await shGET(req("/api/edge/install-edge.sh", { host: 'evil.example"; rm -rf ~; "', "x-forwarded-proto": "https" }));
		const text = await res.text();
		expect(text).toContain(`SHIELD360_DEFAULT_URL="${CLI_INSTALLER_DEFAULT_SERVER}"`);
		expect(text).not.toContain("rm -rf ~");
		expect(edgeInstallerScript("install.sh", "https://x.example")).toBeNull();
	});
});
