import { execFile } from "node:child_process";
import { basename, dirname, isAbsolute, join, resolve, sep, delimiter } from "node:path";
import { SCANNER_PROCESS_REJECTED } from "@/constants/messages/en";

export interface ScannerCommandResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

export interface ScannerProcessRunInput {
	bin: string;
	argv: string[];
	env: NodeJS.ProcessEnv;
	timeoutMs: number;
	cwd?: string;
}

export interface ScannerProcessRunner {
	run(input: ScannerProcessRunInput): Promise<ScannerCommandResult>;
}

const DEFAULT_MAX_BUFFER = 20 * 1024 * 1024;
const TRUSTABL_BIN_NAMES = new Set(["trustabl", "trustabl.exe"]);
const SAFE_FLAG = /^--[a-z][a-z0-9-]{0,62}$/;
const SAFE_TOKEN = /^[A-Za-z0-9._/~+,=-]{1,200}$/;
const SAFE_HTTPS = /^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._/~+=%-]+$/;

function neutralizeScannerToken(token: string): string {
	return String(token).replace(/[^A-Za-z0-9._:/=@+~,%-]/g, "");
}

export function sanitizeScannerBinary(bin: string): string {
	const trimmed = String(bin || "").trim();
	if (neutralizeScannerToken(trimmed) !== trimmed || !trimmed || trimmed.includes("..")) {
		throw new Error(SCANNER_PROCESS_REJECTED);
	}
	const name = basename(trimmed);
	if (!TRUSTABL_BIN_NAMES.has(name)) {
		throw new Error(SCANNER_PROCESS_REJECTED);
	}
	if (trimmed === name) return name;
	if (!isAbsolute(trimmed)) {
		throw new Error(SCANNER_PROCESS_REJECTED);
	}
	return join(dirname(resolve(trimmed)), name);
}

export function sanitizeScannerArgvToken(token: string): string {
	const raw = String(token);
	const value = neutralizeScannerToken(raw);
	if (value !== raw || !value || value.length > 500) {
		throw new Error(SCANNER_PROCESS_REJECTED);
	}
	if (value.startsWith("--")) {
		if (!SAFE_FLAG.test(value)) throw new Error(SCANNER_PROCESS_REJECTED);
		return value;
	}
	if (SAFE_TOKEN.test(value) || SAFE_HTTPS.test(value)) return value;
	throw new Error(SCANNER_PROCESS_REJECTED);
}

export function sanitizeScannerArgv(argv: string[]): string[] {
	if (!Array.isArray(argv) || argv.length > 64) {
		throw new Error(SCANNER_PROCESS_REJECTED);
	}
	return argv.map(sanitizeScannerArgvToken);
}

function sanitizeScannerCwd(cwd?: string): string | undefined {
	if (cwd == null || cwd === "") return undefined;
	const resolved = resolve(cwd);
	if (!isAbsolute(resolved) || resolved.includes(`..${sep}`)) {
		throw new Error(SCANNER_PROCESS_REJECTED);
	}
	return resolved;
}

/**
 * Environment variables a scan may inherit from the server: what a process
 * needs to run, resolve hosts, reach a proxy and trust its certificates.
 * Everything else is left behind, credentials above all.
 */
const SCANNER_ENV_ALLOWLIST = new Set([
	"PATH",
	"HOME",
	"USER",
	"LOGNAME",
	"SHELL",
	"TMPDIR",
	"TMP",
	"TEMP",
	"LANG",
	"LANGUAGE",
	"LC_ALL",
	"LC_CTYPE",
	"TZ",
	"XDG_CACHE_HOME",
	"XDG_CONFIG_HOME",
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"NO_PROXY",
	"http_proxy",
	"https_proxy",
	"no_proxy",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
	"NODE_EXTRA_CA_CERTS",
	"SYSTEMROOT",
	"SystemRoot",
	"COMSPEC",
	"PATHEXT",
	"WINDIR",
	"APPDATA",
	"LOCALAPPDATA",
	"USERPROFILE",
	"PROGRAMDATA",
]);

/**
 * The environment a tenant's scan runs with. Built from an allowlist rather
 * than by copying the server's, so no platform credential (GITHUB_TOKEN,
 * GH_TOKEN, cloud keys, database passwords) reaches the scanner. The only
 * GitHub credential set is the connector's own `token`; git is also kept from
 * the server's global and system configuration, where a credential helper
 * could otherwise answer for it.
 */
export function scannerChildEnv(
	base: Record<string, string | undefined>,
	token?: string
): NodeJS.ProcessEnv {
	const env: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(base)) {
		if (value !== undefined && SCANNER_ENV_ALLOWLIST.has(key)) env[key] = value;
	}
	env.NO_COLOR = "1";
	env.GIT_TERMINAL_PROMPT = "0";
	env.GIT_CONFIG_NOSYSTEM = "1";
	if (process.platform !== "win32") env.GIT_CONFIG_GLOBAL = "/dev/null";
	const own = String(token || "").trim();
	if (own) {
		env.GITHUB_TOKEN = own;
		env.GH_TOKEN = own;
	}
	return env as NodeJS.ProcessEnv;
}

function trustablCommandName(): "trustabl" | "trustabl.exe" {
	return process.platform === "win32" ? "trustabl.exe" : "trustabl";
}

export const defaultScannerProcessRunner: ScannerProcessRunner = {
	run(input) {
		const command = trustablCommandName();
		const argv = sanitizeScannerArgv(input.argv);
		const cwd = sanitizeScannerCwd(input.cwd);
		const safeBin = sanitizeScannerBinary(input.bin);
		const pathPrefix = safeBin === command ? "" : dirname(safeBin);
		const env: NodeJS.ProcessEnv = {
			...input.env,
			PATH: pathPrefix
				? `${pathPrefix}${delimiter}${input.env.PATH || process.env.PATH || ""}`
				: input.env.PATH,
		};
		return new Promise((resolvePromise, reject) => {
			// codeql[js/command-line-injection]: executable is a fixed Trustabl name; argv is neutralized
			execFile(
				command,
				argv,
				{
					cwd,
					env,
					timeout: input.timeoutMs,
					maxBuffer: DEFAULT_MAX_BUFFER,
					windowsHide: true,
					shell: false,
				},
				(error, stdout, stderr) => {
					const out = String(stdout || "");
					const err = String(stderr || "");
					if (!error) {
						resolvePromise({ exitCode: 0, stdout: out, stderr: err });
						return;
					}
					const code =
						typeof (error as NodeJS.ErrnoException & { code?: string | number }).code ===
						"number"
							? Number((error as { code: number }).code)
							: (error as { status?: number }).status;
					if (typeof code === "number") {
						resolvePromise({ exitCode: code, stdout: out, stderr: err });
						return;
					}
					reject(error);
				}
			);
		});
	},
};

let processRunner: ScannerProcessRunner = defaultScannerProcessRunner;

export function getScannerProcessRunner(): ScannerProcessRunner {
	return processRunner;
}

export function setScannerProcessRunnerForTests(runner: ScannerProcessRunner): void {
	processRunner = runner;
}

export function __resetScannerProcessRunnerForTests(): void {
	processRunner = defaultScannerProcessRunner;
}
