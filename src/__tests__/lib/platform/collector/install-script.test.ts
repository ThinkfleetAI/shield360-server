import { execFileSync, spawnSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { installScript, INSTALL_SCRIPTS } from "@/lib/platform/collector/install-script";

const SERVER = "https://app.example.com";

describe("installScript", () => {
	it("publishes a script for each supported shell", () => {
		expect(INSTALL_SCRIPTS).toEqual(["install.sh", "install.ps1"]);
	});

	it("points the shell script at this server and installs everything", () => {
		const script = installScript("install.sh", SERVER);
		// The server is baked in as the default; the URL is assembled at run time.
		expect(script).toContain(`SHIELD360_URL:-${SERVER}`);
		expect(script).toContain("$SERVER/api/cli/download/$TARGET");
		expect(script).toContain("collector enroll --url");
		expect(script).toContain("collector install");
		expect(script).toContain("coding install");
		// The key is read from the environment, never interpolated into the script.
		expect(script).toContain("SHIELD360_INSTALL_KEY");
		expect(script).not.toMatch(/s360i_/);
		// Refuses to run without a key rather than enrolling nothing.
		expect(script).toMatch(/if \[ -z "\$\{SHIELD360_INSTALL_KEY:-\}" \]/);
	});

	it("covers both architectures on each platform", () => {
		const shell = installScript("install.sh", SERVER);
		expect(shell).toContain("arm64|aarch64");
		expect(shell).toContain("x86_64|amd64");
		expect(shell).toContain("Darwin) OS=darwin");
		expect(shell).toContain("Linux)  OS=linux");

		const ps = installScript("install.ps1", SERVER);
		expect(ps).toContain("ARM64");
		expect(ps).toContain("shield360-windows-$arch.exe");
	});

	it("writes the PowerShell script for Windows", () => {
		const script = installScript("install.ps1", SERVER);
		expect(script).toContain("Invoke-WebRequest");
		expect(script).toContain(`"${SERVER}"`);
		expect(script).toContain("$server/api/cli/download/$target");
		expect(script).toContain("collector enroll --url $server");
		// A stray backtick would end the template literal and corrupt the script.
		expect(script).not.toContain("`");
	});

	it("points a missing install key at the current Settings page", () => {
		for (const name of ["install.sh", "install.ps1"]) {
			const script = installScript(name, SERVER);
			expect(script).toMatch(/Settings (→|->) Collection & deployment/);
			expect(script).not.toContain("Visibility");
		}
	});

	it("falls back to the shell script for an unknown name", () => {
		expect(installScript("install.bat", SERVER)).toContain("#!/bin/sh");
	});
});

describe("installScript checksum verification", () => {
	it("checks the shell download against the published sha256 before running it", () => {
		const script = installScript("install.sh", SERVER);
		expect(script).toContain("$SERVER/api/cli/targets");
		expect(script).toContain("SHIELD360_SKIP_CHECKSUM");
		expect(script).toContain("Checksum mismatch");
		// Literal shell, not a template placeholder left behind.
		expect(script).toContain("[0-9a-fA-F]\\{64\\}");
		// A single backslash in the template would have become a raw CR/LF.
		expect(script).toContain("tr -d '\\r\\n'");
		expect(script).not.toContain("\r");
		const verify = script.indexOf('if [ "$ACTUAL" != "$EXPECTED" ]');
		expect(verify).toBeGreaterThan(script.indexOf("/api/cli/download/$TARGET"));
		expect(verify).toBeLessThan(script.indexOf('mv "$TMP/shield360"'));
		expect(verify).toBeLessThan(script.indexOf("collector enroll"));
	});

	it("checks the PowerShell download before it replaces the installed binary", () => {
		const script = installScript("install.ps1", SERVER);
		expect(script).toContain("$server/api/cli/targets");
		expect(script).toContain("SHIELD360_SKIP_CHECKSUM");
		const hash = script.indexOf("Get-FileHash -Algorithm SHA256");
		expect(hash).toBeGreaterThan(script.indexOf("-OutFile $download"));
		expect(hash).toBeLessThan(script.indexOf("Move-Item -Force -Path $download -Destination $binary"));
		expect(hash).toBeLessThan(script.indexOf("collector enroll"));
		// Never written straight over the installed binary.
		expect(script).not.toContain("-OutFile $binary");
	});
});

// Run the generated shell script against a stubbed curl and uname, with a fake
// shield360 that logs how it was called, so the check is exercised for real.
const describeShell = process.platform === "win32" ? describe.skip : describe;

describeShell("generated install.sh against a stubbed server", () => {
	let dir: string;
	let payload: string;
	let goodSha: string;
	const badSha = "0".repeat(64);

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "s360-install-"));
		fs.mkdirSync(path.join(dir, "bin"));
		payload = `#!/bin/sh\necho "$*" >> "${dir}/calls"\n`;
		fs.writeFileSync(path.join(dir, "payload"), payload);
		goodSha = crypto.createHash("sha256").update(payload).digest("hex");
		fs.writeFileSync(
			path.join(dir, "bin", "uname"),
			'#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac\n',
			{ mode: 0o755 }
		);
		fs.writeFileSync(
			path.join(dir, "bin", "curl"),
			[
				"#!/bin/sh",
				'out=""; url=""',
				'while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2 ;; -*) shift ;; *) url=$1; shift ;; esac; done',
				`echo "$url" >> "${dir}/urls"`,
				'case "$url" in',
				`  */api/cli/targets) cat "${dir}/targets" ;;`,
				`  */api/cli/download/shield360-linux-amd64) cp "${dir}/payload" "$out" ;;`,
				"  *) exit 22 ;;",
				"esac",
				"",
			].join("\n"),
			{ mode: 0o755 }
		);
		fs.writeFileSync(path.join(dir, "install.sh"), installScript("install.sh", SERVER));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	function targets(entries: object[]) {
		fs.writeFileSync(path.join(dir, "targets"), JSON.stringify(entries));
	}

	function run(env: Record<string, string> = {}) {
		const result = spawnSync("/bin/sh", [path.join(dir, "install.sh")], {
			env: {
				PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
				HOME: dir,
				SHIELD360_INSTALL_KEY: "test-key",
				SHIELD360_INSTALL_DIR: path.join(dir, "dest"),
				...env,
			} as unknown as NodeJS.ProcessEnv,
			encoding: "utf8",
		});
		const read = (name: string) => {
			try {
				return fs.readFileSync(path.join(dir, name), "utf8");
			} catch {
				return "";
			}
		};
		return {
			status: result.status,
			stdout: result.stdout as string,
			stderr: result.stderr as string,
			calls: read("calls"),
			urls: read("urls"),
			installed: fs.existsSync(path.join(dir, "dest", "shield360")),
		};
	}

	const linux = (sha?: string) => ({
		os: "linux",
		arch: "amd64",
		file: "shield360-linux-amd64",
		version: "1.2.3",
		...(sha ? { sha256: sha } : {}),
	});
	const other = { os: "darwin", arch: "arm64", file: "shield360-darwin-arm64", version: "1.2.3", sha256: badSha };

	it("is valid sh", () => {
		expect(() => execFileSync("/bin/sh", ["-n", path.join(dir, "install.sh")])).not.toThrow();
	});

	it("verifies, installs and enrolls when the sha256 matches", () => {
		targets([other, linux(goodSha.toUpperCase())]);
		const res = run();
		expect(res.stderr).toBe("");
		expect(res.status).toBe(0);
		expect(res.stdout).toContain(`Verified sha256 ${goodSha}`);
		expect(res.installed).toBe(true);
		expect(res.calls).toContain(`collector enroll --url ${SERVER}`);
		expect(res.calls).toContain("collector install");
		expect(res.calls).toContain("coding install");
	});

	it("refuses a mismatch and never runs or installs the binary", () => {
		targets([linux(badSha)]);
		const res = run();
		expect(res.status).not.toBe(0);
		expect(res.stderr).toContain("Checksum mismatch");
		expect(res.installed).toBe(false);
		expect(res.calls).toBe("");
	});

	it("refuses a binary with no published sha256 before downloading it", () => {
		targets([other, linux()]);
		const res = run();
		expect(res.status).not.toBe(0);
		expect(res.stderr).toContain("SHIELD360_SKIP_CHECKSUM=1");
		expect(res.urls).not.toContain("/api/cli/download/");
		expect(res.installed).toBe(false);
		expect(res.calls).toBe("");
	});

	it("installs without a checksum only when SHIELD360_SKIP_CHECKSUM=1, and says so", () => {
		targets([linux()]);
		const res = run({ SHIELD360_SKIP_CHECKSUM: "1" });
		expect(res.status).toBe(0);
		expect(res.stderr).toContain("without checking its sha256");
		expect(res.installed).toBe(true);
		expect(res.calls).toContain("collector enroll");
	});

	it("still refuses to run without an install key, before any request", () => {
		targets([linux(goodSha)]);
		const res = run({ SHIELD360_INSTALL_KEY: "" });
		expect(res.status).toBe(1);
		expect(res.stderr).toContain("SHIELD360_INSTALL_KEY is not set");
		expect(res.urls).toBe("");
	});
});
