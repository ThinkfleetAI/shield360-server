/**
 * SHIELD: Shield360 Edge setup — what WAF & RASP → Edge instances → Install hands the
 * user to copy: a starting edge.yaml for one app behind Edge, and the enroll
 * and docker commands with this server, the environment's config public key
 * (public by nature) and placeholders for the two secrets (API key and
 * enrollment token), which never go into a generated command.
 *
 * Pure functions, safe on the client. Every value written into YAML is
 * checked first and emitted as a JSON string, which YAML reads as a
 * double-quoted scalar, so nothing typed into the form can add keys.
 */

export type EdgeOs = "linux" | "darwin" | "windows";
export type EdgeProtectionMode = "monitor" | "block";

export type EdgeSetupInput = {
	server: string;
	app: string;
	upstream: string;
	port: number;
	mode: EdgeProtectionMode;
};

export type EdgeSetupProblem = "app" | "upstream" | "port";

export const EDGE_SETUP_DEFAULTS: Omit<EdgeSetupInput, "server"> = {
	app: "my-app",
	upstream: "http://localhost:3000",
	port: 8080,
	mode: "monitor",
};

const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** What is wrong with the form, or an empty list. */
export function edgeSetupProblems(input: Omit<EdgeSetupInput, "server">): EdgeSetupProblem[] {
	const out: EdgeSetupProblem[] = [];
	if (!APP_NAME.test(input.app)) out.push("app");
	if (!validUpstream(input.upstream)) out.push("upstream");
	if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535 || input.port === 9901) out.push("port");
	return out;
}

function validUpstream(value: string): boolean {
	if (!value || value.length > 2048 || /\s/.test(value)) return false;
	try {
		const url = new URL(value);
		return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.username && !url.password;
	} catch {
		return false;
	}
}

const q = (value: string) => JSON.stringify(value);

/** A starting edge.yaml: one route to the app, WAF and runtime protection in the chosen mode. */
export function edgeConfigYaml(input: EdgeSetupInput): string {
	return [
		`listen: ${q(`:${input.port}`)}`,
		`admin_listen: ":9901"`,
		`shield360:`,
		`  url: ${q(input.server)}`,
		`  cache_dir: ./edge-cache`,
		`routes:`,
		`  - name: web`,
		`    upstream: ${q(input.upstream)}`,
		`    app: ${q(input.app)}`,
		`    rasp:`,
		`      mode: ${input.mode}`,
		`    waf:`,
		`      enabled: true`,
		`      mode: ${input.mode}`,
		``,
	].join("\n");
}

/** The JWK as one line, or the placeholder when it could not be read. */
function publicKeyValue(publicKey: Record<string, string> | null | undefined): string {
	return publicKey ? JSON.stringify(publicKey) : "<config-public-key>";
}

/** Enroll once, then start. The two secrets stay placeholders. */
export function edgeEnrollCommand(os: EdgeOs, publicKey?: Record<string, string> | null): string {
	const key = publicKeyValue(publicKey);
	if (os === "windows") {
		return [
			`$env:SHIELD360_API_KEY = "<app-api-key>"`,
			`$env:SHIELD360_CONFIG_PUBLIC_KEY = '${key.replace(/'/g, "''")}'`,
			`$env:SHIELD360_EDGE_ENROLLMENT_TOKEN = "<enrollment-token>"`,
			`shield360-edge enroll --config edge.yaml`,
			`shield360-edge --config edge.yaml`,
		].join("\n");
	}
	return [
		`export SHIELD360_API_KEY=<app-api-key>`,
		`export SHIELD360_CONFIG_PUBLIC_KEY='${key.replace(/'/g, `'\\''`)}'`,
		`export SHIELD360_EDGE_ENROLLMENT_TOKEN=<enrollment-token>`,
		`shield360-edge enroll --config edge.yaml`,
		`shield360-edge --config edge.yaml`,
	].join("\n");
}

/** The container alternative, with the same settings. In a container the upstream is not localhost. */
export function edgeDockerCommand(input: { server: string; port: number; image: string; tagPrefix?: string; version?: string; publicKey?: Record<string, string> | null }): string {
	const tag = (input.tagPrefix ?? "") + (input.version && /^\d+\.\d+\.\d+$/.test(input.version) ? input.version : "latest");
	const key = publicKeyValue(input.publicKey).replace(/'/g, `'\\''`);
	return [
		`docker run -d --name shield360-edge -p ${input.port}:${input.port} \\`,
		`  -e SHIELD360_URL=${input.server} \\`,
		`  -e SHIELD360_API_KEY=<app-api-key> \\`,
		`  -e SHIELD360_CONFIG_PUBLIC_KEY='${key}' \\`,
		`  -e SHIELD360_EDGE_ENROLLMENT_TOKEN=<enrollment-token> \\`,
		`  -v "$PWD/edge.yaml:/etc/shield360-edge/edge.yaml:ro" \\`,
		`  -v shield360-edge-cache:/var/lib/shield360-edge \\`,
		`  --read-only --security-opt no-new-privileges:true ${input.image}:${tag}`,
	].join("\n");
}
