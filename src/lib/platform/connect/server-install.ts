/**
 * SHIELD: one-line server install — the command for a Linux or Windows server
 * (cli/scripts/install-server.{sh,ps1}) with what the person picked: host
 * metrics, log files and a syslog listener, plus the journal on Linux and the
 * Event Log on Windows, which the collector reads by default. Pure: the key
 * is only ever $SHIELD360_API_KEY, typed by the person on the server, and
 * passed to sudo through the environment (--preserve-env), never on a command
 * line another user could read in ps.
 */
import { shellQuote } from "@/lib/platform/connect/snippets";

export type ServerOs = "linux" | "windows";
export type ServerInstall = { os: ServerOs; hostMetrics: boolean; files: string[]; syslogListen: string };

export const DEFAULT_SERVER_INSTALL: ServerInstall = { os: "linux", hostMetrics: true, files: [], syslogListen: "" };

const trimUrl = (url: string) => url.replace(/\/+$/, "");
/** A log path or glob a command may carry: absolute, printable, no quotes or ';'. */
const LINUX_PATH = /^\/[^\0\n\r'";`$\\]{0,511}$/;
const WINDOWS_PATH = /^[A-Za-z]:\\[^\0\n\r'";`$]{0,511}$/;
const LISTEN = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]|localhost):\d{1,5}$/;

export const serverLogPath = (os: ServerOs, value: string): string | null => {
	const v = value.trim();
	return (os === "linux" ? LINUX_PATH : WINDOWS_PATH).test(v) ? v : null;
};
export const syslogAddress = (value: string): string | null => (LISTEN.test(value.trim()) ? value.trim() : null);

export type ServerSnippet = { id: string; language: string; code: string };

export function serverInstallSnippets(url: string, s: ServerInstall): ServerSnippet[] {
	const server = trimUrl(url);
	const files = s.files.map((f) => serverLogPath(s.os, f)).filter((f): f is string => !!f);
	const listen = syslogAddress(s.syslogListen);
	if (s.os === "linux") {
		const args = [...(s.hostMetrics ? ["--host-metrics"] : []), ...files.flatMap((f) => ["--file", shellQuote(f)]), ...(listen ? ["--syslog-listen", listen] : [])];
		const command = [`curl -fsSL ${server}/api/cli/install-server.sh \\`, `  | sudo --preserve-env=SHIELD360_API_KEY sh${args.length ? ` -s -- ${args.join(" ")}` : ""}`].join("\n");
		return [
			{ id: "server-key", language: "bash", code: "printf 'Shield360 API key: '; stty -echo; read -r SHIELD360_API_KEY; stty echo; echo; export SHIELD360_API_KEY" },
			{ id: "server-install", language: "bash", code: command },
			{ id: "server-check", language: "bash", code: "shield360 collector system-logs status" },
		];
	}
	const env = [
		"$env:SHIELD360_API_KEY = '<your API key>'",
		...(s.hostMetrics ? ["$env:SHIELD360_HOST_METRICS = '1'"] : []),
		...(files.length ? [`$env:SHIELD360_LOG_FILES = '${files.join(";")}'`] : []),
		...(listen ? [`$env:SHIELD360_SYSLOG_LISTEN = '${listen}'`] : []),
	];
	return [
		{ id: "server-key", language: "powershell", code: env.join("\n") },
		{ id: "server-install", language: "powershell", code: `irm ${server}/api/cli/install-server.ps1 | iex` },
		{ id: "server-check", language: "powershell", code: "& \"$env:ProgramFiles\\Shield360\\shield360.exe\" collector system-logs status" },
	];
}
