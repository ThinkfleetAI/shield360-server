/**
 * @jest-environment node
 *
 * SHIELD: one-line server install — the console's command: the key only as
 * $SHIELD360_API_KEY, handed to sudo through the environment and never on a
 * command line; each option the installer's own; and nothing that is not a
 * safe path or address.
 */
import { DEFAULT_SERVER_INSTALL, serverInstallSnippets, serverLogPath, syslogAddress } from "@/lib/platform/connect/server-install";

const URL_ = "https://app.shield360.ai/";

it("builds the Linux line with the key in the environment, never on sudo's command line", () => {
	const [key, install] = serverInstallSnippets(URL_, { ...DEFAULT_SERVER_INSTALL, files: ["/var/log/nginx/*.log"], syslogListen: "127.0.0.1:5514" });
	expect(key.code).toContain("stty -echo");
	expect(key.code).not.toMatch(/SHIELD360_API_KEY=\S/);
	expect(install.code).toBe(
		["curl -fsSL https://app.shield360.ai/api/cli/install-server.sh \\", "  | sudo --preserve-env=SHIELD360_API_KEY sh -s -- --host-metrics --file '/var/log/nginx/*.log' --syslog-listen 127.0.0.1:5514"].join("\n")
	);
});

it("builds the Windows line from environment variables", () => {
	const [env, install] = serverInstallSnippets(URL_, { os: "windows", hostMetrics: true, files: ["C:\\logs\\app\\*.log"], syslogListen: "" });
	expect(env.code).toContain("$env:SHIELD360_API_KEY = '<your API key>'");
	expect(env.code).toContain("$env:SHIELD360_HOST_METRICS = '1'");
	expect(env.code).toContain("$env:SHIELD360_LOG_FILES = 'C:\\logs\\app\\*.log'");
	expect(install.code).toBe("irm https://app.shield360.ai/api/cli/install-server.ps1 | iex");
});

it("drops paths and addresses that could break out of the command", () => {
	const [, install] = serverInstallSnippets(URL_, { os: "linux", hostMetrics: false, files: ["/var/log/x'; rm -rf /", "relative.log", "/ok/$(id)"], syslogListen: "0.0.0.0:514; reboot" });
	expect(install.code).toBe(["curl -fsSL https://app.shield360.ai/api/cli/install-server.sh \\", "  | sudo --preserve-env=SHIELD360_API_KEY sh"].join("\n"));
	expect(serverLogPath("windows", "C:\\a'b")).toBeNull();
	expect(syslogAddress("[::1]:5514")).toBe("[::1]:5514");
});
