/**
 * SHIELD: Connect an app — the configuration for each runtime and way of
 * running, with the key placed only where it belongs.
 */
import {
	AVAILABLE_RUNTIMES,
	CONNECT_RUNTIMES,
	CONNECT_TARGETS,
	KEY_PLACEHOLDER,
	connectEnv,
	connectSnippets,
	shellQuote,
	yamlQuote,
	type ConnectOptions,
} from "@/lib/platform/connect/snippets";

const base: ConnectOptions = {
	app: "orders-api",
	environment: "production",
	url: "https://app.shield360.ai",
	apiKey: "shield360-abc+def/ghi=",
	rasp: true,
	logs: true,
	bundled: false,
};

describe("connect snippets", () => {
	it("offers configuration only for runtimes whose SDK is published", () => {
		expect([...AVAILABLE_RUNTIMES]).toEqual(["node"]);
		for (const runtime of CONNECT_RUNTIMES.filter((r) => !AVAILABLE_RUNTIMES.has(r))) {
			for (const target of CONNECT_TARGETS) expect(connectSnippets(runtime, target, base)).toEqual([]);
		}
	});

	it("names the app, the environment and this Shield360, with RASP in monitor and logs from stdout", () => {
		expect(Object.fromEntries(connectEnv(base))).toEqual({
			NODE_OPTIONS: "--require shield360/register",
			OTEL_SERVICE_NAME: "orders-api",
			OTEL_DEPLOYMENT_ENVIRONMENT: "production",
			SHIELD360_URL: "https://app.shield360.ai",
			SHIELD360_API_KEY: "shield360-abc+def/ghi=",
			SHIELD360_RASP: "monitor",
			SHIELD360_CAPTURE_LOGS: "true",
			SHIELD360_CAPTURE_STDIO: "true",
		});
	});

	it("leaves RASP and logs out when unticked, and turns the ESM hook and call sites off for a bundled app", () => {
		const env = Object.fromEntries(connectEnv({ ...base, rasp: false, logs: false, bundled: true }));
		expect(env.SHIELD360_RASP).toBeUndefined();
		expect(env.SHIELD360_CAPTURE_LOGS).toBeUndefined();
		expect(env).toMatchObject({ SHIELD360_ESM_HOOK: "off", SHIELD360_CAPTURE_CODE_LOCATION: "false" });
	});

	it("shows a placeholder until the key is created", () => {
		for (const target of CONNECT_TARGETS) {
			const all = connectSnippets("node", target, { ...base, apiKey: null }).map((s) => s.code).join("\n");
			expect(all).toContain("your API key");
			expect(all).not.toContain("shield360-abc");
		}
		expect(KEY_PLACEHOLDER).toBe("<your API key>");
	});

	it("server: install, exports quoted for the shell, and the preload on the start command", () => {
		const [install, env, start] = connectSnippets("node", "server", base);
		expect(install.code).toBe("npm install shield360");
		expect(env.code).toContain("export SHIELD360_API_KEY=shield360-abc+def/ghi=");
		expect(env.code).not.toContain("NODE_OPTIONS");
		expect(start.code).toBe("node --require shield360/register app.js");
	});

	it("docker: every variable as -e, NODE_OPTIONS quoted since it holds a space", () => {
		const run = connectSnippets("node", "docker", base)[1].code;
		expect(run).toContain("-e NODE_OPTIONS='--require shield360/register'");
		expect(run).toContain("-e OTEL_SERVICE_NAME=orders-api");
	});

	it("kubernetes: the key only in the Secret, the env reading it from there", () => {
		const [, secret, env] = connectSnippets("node", "kubernetes", base);
		expect(secret.code).toBe("kubectl create secret generic shield360 --from-literal=SHIELD360_API_KEY=shield360-abc+def/ghi=");
		expect(env.code).not.toContain("shield360-abc");
		expect(env.code).toContain("secretKeyRef: { name: shield360, key: SHIELD360_API_KEY }");
		expect(env.code).toContain('- name: SHIELD360_URL\n  value: "https://app.shield360.ai"');
	});

	it("quotes values that would break the shell or YAML", () => {
		expect(shellQuote("it's here")).toBe(`'it'\\''s here'`);
		expect(shellQuote("$(rm -rf /)")).toBe("'$(rm -rf /)'");
		expect(yamlQuote('say "hi" \\ there')).toBe('"say \\"hi\\" \\\\ there"');
	});
});
