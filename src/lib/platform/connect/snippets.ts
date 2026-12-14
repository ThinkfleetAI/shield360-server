/**
 * SHIELD: Connect an app — the configuration a person pastes to connect an app
 * to Shield360, for the runtime and the way it runs that they picked.
 *
 * Only runtimes whose SDK is published offer configuration (`available`); the
 * rest are listed as coming, never with install commands that would fail.
 * Pure and client-safe: the page renders what this returns, and the tests
 * hold every combination to it.
 */

export const CONNECT_RUNTIMES = ["node", "python", "dotnet", "java", "go", "rust", "php"] as const;
export type ConnectRuntime = (typeof CONNECT_RUNTIMES)[number];

/** Runtimes whose SDK can be installed from its public registry today. */
export const AVAILABLE_RUNTIMES: ReadonlySet<ConnectRuntime> = new Set<ConnectRuntime>(["node"]);

export const CONNECT_TARGETS = ["kubernetes", "docker", "server"] as const;
export type ConnectTarget = (typeof CONNECT_TARGETS)[number];

export type ConnectOptions = {
	app: string;
	environment: string;
	/** The Shield360 address the app sends to: this deployment's own origin. */
	url: string;
	/** The key created for the app, or null before it is created (a placeholder is shown). */
	apiKey: string | null;
	rasp: boolean;
	logs: boolean;
	/** Bundled into one file (esbuild, webpack, ncc): the ESM loader hook and call sites cost too much memory there. */
	bundled: boolean;
};

export type ConnectSnippetId = "install" | "exports" | "start" | "run" | "secret" | "container-env";
export type ConnectSnippet = { id: ConnectSnippetId; language: string; code: string };

export const KEY_PLACEHOLDER = "<your API key>";
/** The Kubernetes Secret the configuration reads the key from. */
export const KUBERNETES_SECRET = "shield360";

const REGISTER = "shield360/register";

/** The environment variables, in the order they are shown; the key last but one so it stands out. */
export function connectEnv(o: ConnectOptions): [string, string][] {
	const env: [string, string][] = [
		["NODE_OPTIONS", `--require ${REGISTER}`],
		["OTEL_SERVICE_NAME", o.app],
		["OTEL_DEPLOYMENT_ENVIRONMENT", o.environment],
		["SHIELD360_URL", o.url],
		["SHIELD360_API_KEY", o.apiKey || KEY_PLACEHOLDER],
	];
	if (o.rasp) env.push(["SHIELD360_RASP", "monitor"]);
	if (o.logs) env.push(["SHIELD360_CAPTURE_LOGS", "true"], ["SHIELD360_CAPTURE_STDIO", "true"]);
	if (o.bundled) env.push(["SHIELD360_ESM_HOOK", "off"], ["SHIELD360_CAPTURE_CODE_LOCATION", "false"]);
	return env;
}

/** A value quoted for a POSIX shell: single quotes, any single quote closed and escaped. */
export function shellQuote(value: string): string {
	return /^[A-Za-z0-9_./:@=,+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** A value quoted for YAML: double quotes with backslashes and quotes escaped. */
export function yamlQuote(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** What to paste, in order, or [] for a runtime that is not available yet. */
export function connectSnippets(runtime: ConnectRuntime, target: ConnectTarget, o: ConnectOptions): ConnectSnippet[] {
	if (!AVAILABLE_RUNTIMES.has(runtime)) return [];
	const env = connectEnv(o);
	const install: ConnectSnippet = { id: "install", language: "bash", code: "npm install shield360" };

	if (target === "server") {
		const exports = env.filter(([name]) => name !== "NODE_OPTIONS").map(([name, value]) => `export ${name}=${shellQuote(value)}`);
		return [
			install,
			{ id: "exports", language: "bash", code: exports.join("\n") },
			{ id: "start", language: "bash", code: `node --require ${REGISTER} app.js` },
		];
	}

	if (target === "docker") {
		const flags = env.map(([name, value]) => `  -e ${name}=${shellQuote(value)} \\`);
		return [install, { id: "run", language: "bash", code: ["docker run \\", ...flags, `  your-image:tag`].join("\n") }];
	}

	// Kubernetes: the key in a Secret, everything else in the container's env.
	const secret = `kubectl create secret generic ${KUBERNETES_SECRET} --from-literal=SHIELD360_API_KEY=${shellQuote(o.apiKey || KEY_PLACEHOLDER)}`;
	const yaml = env.map(([name, value]) =>
		name === "SHIELD360_API_KEY"
			? `- name: ${name}\n  valueFrom:\n    secretKeyRef: { name: ${KUBERNETES_SECRET}, key: ${name} }`
			: `- name: ${name}\n  value: ${yamlQuote(value)}`
	);
	return [install, { id: "secret", language: "bash", code: secret }, { id: "container-env", language: "yaml", code: yaml.join("\n") }];
}
