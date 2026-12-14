jest.mock("fs", () => ({
	existsSync: jest.fn(),
	statSync: jest.fn(),
	readFileSync: jest.fn(),
	createReadStream: jest.fn(),
}));

import { existsSync, readFileSync, statSync } from "fs";
import {
	availableCliTargets,
	CLI_INSTALLERS,
	CLI_TARGETS,
	cliDistChecksums,
	cliDistVersion,
	findCliTarget,
	resolveCliBinary,
} from "@/lib/platform/collector/cli-dist";

const mockExists = existsSync as jest.Mock;
const mockStat = statSync as jest.Mock;
const mockRead = readFileSync as jest.Mock;

beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_CLI_DIST_DIR = "/dist";
	mockStat.mockReturnValue({ isFile: () => true, size: 20_000_000 });
});

describe("findCliTarget", () => {
	it("covers every supported platform", () => {
		expect(CLI_TARGETS.map((t) => `${t.os}/${t.arch}`).sort()).toEqual([
			"darwin/amd64",
			"darwin/arm64",
			"linux/amd64",
			"linux/arm64",
			"windows/amd64",
			"windows/arm64",
		]);
	});

	it("only accepts names it published, including installers", () => {
		expect(findCliTarget("shield360-darwin-arm64")).toBeDefined();
		expect(findCliTarget("shield360-windows-amd64.exe")).toBeDefined();
		expect(findCliTarget("shield360-macos.pkg")?.installer).toBe(true);
		expect(findCliTarget("shield360-windows-arm64.msi")?.installer).toBe(true);
		expect(findCliTarget("shield360-windows-amd64.msi.signed")).toBeUndefined();
		expect(findCliTarget("shield360-plan9-mips")).toBeUndefined();
	});

	it("publishes the macOS package and a Windows MSI per architecture", () => {
		expect(CLI_INSTALLERS.map((i) => i.file)).toEqual([
			"shield360-macos.pkg",
			"shield360-windows-amd64.msi",
			"shield360-windows-arm64.msi",
		]);
		expect(CLI_INSTALLERS.filter((i) => i.os === "windows").map((i) => i.arch)).toEqual(["amd64", "arm64"]);
	});

	// The download route takes its file name from the URL, so anything outside
	// the published list — including a traversal attempt — must not resolve.
	it.each(["../../../etc/passwd", "..%2f..%2fetc%2fpasswd", "/etc/passwd", "shield360-darwin-arm64/../../secret"])(
		"refuses %s",
		(name) => {
			expect(findCliTarget(name)).toBeUndefined();
			expect(resolveCliBinary(name)).toBeNull();
			expect(mockExists).not.toHaveBeenCalled();
		}
	);
});

describe("resolveCliBinary", () => {
	it("returns the configured directory's copy when it exists", () => {
		mockExists.mockImplementation((path: string) => path === "/dist/shield360-linux-amd64");
		expect(resolveCliBinary("shield360-linux-amd64")).toBe("/dist/shield360-linux-amd64");
	});

	it("returns null when this deployment ships no binaries", () => {
		mockExists.mockReturnValue(false);
		expect(resolveCliBinary("shield360-linux-amd64")).toBeNull();
	});
});

describe("availableCliTargets", () => {
	it("lists only the platforms present on disk", () => {
		mockExists.mockImplementation((path: string) => String(path).endsWith("shield360-darwin-arm64"));
		const available = availableCliTargets();
		expect(available.map((t) => t.file)).toEqual(["shield360-darwin-arm64"]);
		expect(available[0].size).toBe(20_000_000);
		expect(available[0].signed).toBe(false);
	});

	it("offers the installer first, and reports whether it was signed", () => {
		// The build script writes a `.signed` marker only after notarizing.
		mockExists.mockImplementation((path: string) => !String(path).endsWith("shield360-macos.pkg.signed"));
		let available = availableCliTargets();
		expect(available[0].file).toBe("shield360-macos.pkg");
		expect(available[0].signed).toBe(false);

		mockExists.mockReturnValue(true);
		available = availableCliTargets();
		expect(available[0].signed).toBe(true);
	});

	// sign-cli.yml writes a marker beside every file it signs, binaries
	// included, so the setup screen warns only about what is really unsigned.
	it("reports each Windows file as signed only with its own marker", () => {
		const present = new Set([
			"/dist/shield360-windows-amd64.exe",
			"/dist/shield360-windows-amd64.exe.signed",
			"/dist/shield360-windows-amd64.msi",
			"/dist/shield360-windows-amd64.msi.signed",
			"/dist/shield360-windows-arm64.exe",
		]);
		mockExists.mockImplementation((path: string) => present.has(String(path)));
		const byFile = Object.fromEntries(availableCliTargets().map((t) => [t.file, t.signed]));
		expect(byFile).toEqual({
			"shield360-windows-amd64.msi": true,
			"shield360-windows-amd64.exe": true,
			"shield360-windows-arm64.exe": false,
		});
	});
});

describe("what installed machines update from", () => {
	const files: Record<string, string> = {
		"/dist/VERSION": "qa-8956f32\n",
		"/dist/SHA256SUMS": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  shield360-darwin-arm64\nbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *shield360-linux-amd64\n",
	};

	beforeEach(() => {
		mockRead.mockImplementation((path: string) => {
			if (!(path in files)) throw new Error("ENOENT");
			return files[path];
		});
	});

	it("publishes the build's version and each binary's checksum beside the download", () => {
		mockExists.mockImplementation((path: string) => String(path).startsWith("/dist/") && !String(path).endsWith(".signed"));
		expect(cliDistVersion()).toBe("qa-8956f32");
		expect(cliDistChecksums()).toEqual({
			"shield360-darwin-arm64": "a".repeat(64),
			"shield360-linux-amd64": "b".repeat(64),
		});
		const darwin = availableCliTargets().find((t) => t.file === "shield360-darwin-arm64");
		expect(darwin?.version).toBe("qa-8956f32");
		expect(darwin?.sha256).toBe("a".repeat(64));
		const windows = availableCliTargets().find((t) => t.file === "shield360-windows-amd64.exe");
		expect(windows?.sha256).toBeUndefined();
	});

	it("publishes no version for a dev build or a checkout without one, so nothing updates from it", () => {
		files["/dist/VERSION"] = "dev\n";
		mockExists.mockImplementation((path: string) => String(path).startsWith("/dist/"));
		expect(cliDistVersion()).toBeNull();
		expect(availableCliTargets()[0].version).toBeUndefined();

		mockExists.mockImplementation((path: string) => String(path).startsWith("/dist/") && !String(path).endsWith("VERSION"));
		expect(cliDistVersion()).toBeNull();
		files["/dist/VERSION"] = "qa-8956f32\n";
	});
});
