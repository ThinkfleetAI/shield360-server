// SHIELD: what the AI proxy panel on Settings -> Collection & deployment
// shows: the commands that set the proxy up on a machine or in a container,
// the base URLs apps point at it, and the connected proxies. Plain text
// builders, shared by the panel (client) and the route (server), so both say
// the same thing and the snippets are tested without rendering.
//
// The contract is `shield360 proxy` (cli/internal/proxy) and
// docs/latest/cli/proxy.mdx.

export const PROXY_PORT = 8787;
export const PROXY_LOCAL_BASE = `http://127.0.0.1:${PROXY_PORT}`;
/** Stands in for the proxy's address in container mode. */
export const PROXY_HOST_PLACEHOLDER = `http://<proxy-host>:${PROXY_PORT}`;
export const PROXY_KEY_PLACEHOLDER = "<install-key>";
export const PROXY_TOKEN_PLACEHOLDER = "<access-token>";
/** The image buildCommand() tags; no registry publishes one yet. */
export const PROXY_IMAGE = "shield360-proxy:local";
export const PROXY_TOKEN_HEADER = "X-Shield360-Proxy-Token";
export const PROXY_TOKEN_ENV = "SHIELD360_PROXY_ACCESS_TOKEN";
export const PROXY_STATE_DIR = "/var/lib/shield360-proxy";
/** The heartbeat mode a proxy reports (the collector's are watch and run). */
export const PROXY_HEARTBEAT_MODE = "proxy";
/**
 * Leaves out AI proxy heartbeats where the heartbeat table is read as the list
 * of computers: a proxy (often a container) is not a person's computer.
 */
export const NOT_PROXY_HEARTBEAT_SQL = `mode != '${PROXY_HEARTBEAT_MODE}'`;
/** A proxy heartbeats every minute; five without one is stale. */
export const PROXY_STALE_AFTER_MS = 5 * 60 * 1000;

/** Fired by the policy form after it saves, so the proxy panel's summary refreshes. */
export const COLLECTOR_POLICY_SAVED_EVENT = "shield360-collector-policy-saved";


export type ProxyOs = "macos" | "linux" | "windows";
export type ProxyMode = "local" | "container";
export type ProxyStatus = "active" | "stale" | "never" | "revoked";

/** One connected proxy, as GET /api/collector/proxies returns it. */
export type ProxyRow = {
	id: string;
	hostname: string;
	version: string;
	/** Runs on a machine and uses its collector's enrolment. */
	sharedEnrolment: boolean;
	enrolledAt: string | null;
	lastSeenAt: string | null;
	revokedAt: string | null;
	status: ProxyStatus;
	policyVersion: string | null;
	policyFetchedAt: string | null;
	/** local | remote, from the heartbeat. */
	listenMode: string | null;
	upstreams: string[];
	inspected: number;
	blocked: number;
};

export type ProxyListResponse = {
	baseUrl: string | null;
	proxies: ProxyRow[];
	heartbeatsUnavailable: boolean;
	/** SHIELD: Shield360's hosted proxy, where this deployment runs one. */
	hostedProxy?: { url: string; region: string | null } | null;
};

const keyOr = (key: string | null | undefined) => key || PROXY_KEY_PLACEHOLDER;
const tokenOr = (token: string | null | undefined) => token || PROXY_TOKEN_PLACEHOLDER;

/** Enrol the proxy as its own device. The key goes in the environment, never an argument. */
export function enrolCommand(os: ProxyOs, baseUrl: string, key: string | null): string {
	if (os === "windows") {
		return [`$env:SHIELD360_INSTALL_KEY = "${keyOr(key)}"`, `shield360 proxy enroll --url ${baseUrl}`].join("\n");
	}
	return `SHIELD360_INSTALL_KEY=${keyOr(key)} shield360 proxy enroll --url ${baseUrl}`;
}

export const INSTALL_COMMAND = "shield360 proxy install";
export const STATUS_COMMAND = "shield360 proxy status";
/**
 * SHIELD: builds the proxy image from the CLI this Shield360 server serves
 * (install-cli.sh checks its sha256), so no source checkout or registry is
 * needed. The same entrypoint, user and state directory as deploy/proxy/Dockerfile.
 */
export function buildCommand(baseUrl: string): string {
	return [
		`docker build -t ${PROXY_IMAGE} - <<'EOF'`,
		"FROM debian:bookworm-slim",
		"RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \\",
		" && rm -rf /var/lib/apt/lists/*",
		`RUN curl -fsSL ${baseUrl}/api/cli/install-cli.sh | SHIELD360_INSTALL_DIR=/usr/local/bin sh \\`,
		` && mkdir -p ${PROXY_STATE_DIR} && chown 65532:65532 ${PROXY_STATE_DIR} && chmod 0700 ${PROXY_STATE_DIR}`,
		`ENV SHIELD360_PROXY_STATE_DIR=${PROXY_STATE_DIR}`,
		"USER 65532:65532",
		`VOLUME ["${PROXY_STATE_DIR}"]`,
		`EXPOSE ${PROXY_PORT}`,
		`ENTRYPOINT ["shield360", "proxy", "serve", "--listen", "0.0.0.0:${PROXY_PORT}", "--allow-remote"]`,
		"EOF",
	].join("\n");
}

export function dockerRunCommand(baseUrl: string, key: string | null, token: string | null): string {
	return [
		"docker run -d --name shield360-proxy --restart unless-stopped \\",
		`  -p ${PROXY_PORT}:${PROXY_PORT} \\`,
		`  -e SHIELD360_URL=${baseUrl} \\`,
		`  -e SHIELD360_INSTALL_KEY=${keyOr(key)} \\`,
		`  -e ${PROXY_TOKEN_ENV}=${tokenOr(token)} \\`,
		`  -v shield360-proxy-state:${PROXY_STATE_DIR} \\`,
		`  ${PROXY_IMAGE}`,
	].join("\n");
}

export function composeSnippet(baseUrl: string, key: string | null, token: string | null): string {
	return [
		"services:",
		"  shield360-proxy:",
		`    image: ${PROXY_IMAGE}`,
		"    restart: unless-stopped",
		"    environment:",
		`      SHIELD360_URL: ${baseUrl}`,
		`      SHIELD360_INSTALL_KEY: ${keyOr(key)}`,
		`      ${PROXY_TOKEN_ENV}: ${tokenOr(token)}`,
		"    ports:",
		`      - "${PROXY_PORT}:${PROXY_PORT}"`,
		"    volumes:",
		`      - shield360-proxy-state:${PROXY_STATE_DIR}`,
		"volumes:",
		"  shield360-proxy-state:",
	].join("\n");
}

export function kubernetesSecretCommand(baseUrl: string, key: string | null, token: string | null): string {
	return [
		"kubectl create secret generic shield360-proxy \\",
		`  --from-literal=SHIELD360_URL=${baseUrl} \\`,
		`  --from-literal=SHIELD360_INSTALL_KEY=${keyOr(key)} \\`,
		`  --from-literal=${PROXY_TOKEN_ENV}=${tokenOr(token)}`,
	].join("\n");
}

/** SHIELD: the Deployment and Service (as deploy/proxy/kubernetes.yaml), for `kubectl apply -f -`. */
export function kubernetesManifest(image = PROXY_IMAGE): string {
	return [
		"kubectl apply -f - <<'EOF'",
		"apiVersion: apps/v1",
		"kind: Deployment",
		"metadata:",
		"  name: shield360-proxy",
		"  labels: { app: shield360-proxy }",
		"spec:",
		"  replicas: 1",
		"  selector:",
		"    matchLabels: { app: shield360-proxy }",
		"  template:",
		"    metadata:",
		"      labels: { app: shield360-proxy }",
		"    spec:",
		"      securityContext:",
		"        runAsNonRoot: true",
		"        runAsUser: 65532",
		"        runAsGroup: 65532",
		"        fsGroup: 65532",
		"        seccompProfile: { type: RuntimeDefault }",
		"      containers:",
		"        - name: proxy",
		`          image: ${image} # the image you built and pushed to your registry`,
		"          envFrom:",
		"            - secretRef: { name: shield360-proxy }",
		"          ports:",
		`            - { name: http, containerPort: ${PROXY_PORT} }`,
		"          readinessProbe:",
		"            httpGet: { path: /healthz, port: http }",
		"            periodSeconds: 10",
		"          livenessProbe:",
		"            httpGet: { path: /healthz, port: http }",
		"            initialDelaySeconds: 30",
		"            periodSeconds: 30",
		"          resources:",
		"            requests: { cpu: 100m, memory: 128Mi }",
		'            limits: { cpu: "2", memory: 512Mi }',
		"          securityContext:",
		"            allowPrivilegeEscalation: false",
		"            readOnlyRootFilesystem: true",
		'            capabilities: { drop: ["ALL"] }',
		"          volumeMounts:",
		`            - { name: state, mountPath: ${PROXY_STATE_DIR} }`,
		"      volumes:",
		"        - name: state",
		"          emptyDir: {}",
		"---",
		"apiVersion: v1",
		"kind: Service",
		"metadata:",
		"  name: shield360-proxy",
		"spec:",
		"  selector: { app: shield360-proxy }",
		"  ports:",
		`    - { name: http, port: ${PROXY_PORT}, targetPort: http }`,
		"EOF",
	].join("\n");
}

export type AppSnippet = { id: "openai" | "anthropic" | "gemini" | "litellm"; baseUrl: string; env: string; code: string };

/**
 * How apps reach the proxy: the base URL per provider, the environment form,
 * and a code or config snippet. In container mode each also sends the access
 * token, read from the app's environment rather than written into its code.
 */
export function appSnippets(mode: ProxyMode): AppSnippet[] {
	const base = mode === "local" ? PROXY_LOCAL_BASE : PROXY_HOST_PLACEHOLDER;
	const remote = mode === "container";
	const pyHeaders = remote ? `, default_headers={"${PROXY_TOKEN_HEADER}": os.environ["${PROXY_TOKEN_ENV}"]}` : "";
	const envToken = remote ? `\n${PROXY_TOKEN_ENV}=${PROXY_TOKEN_PLACEHOLDER}  # sent as ${PROXY_TOKEN_HEADER}` : "";
	return [
		{
			id: "openai",
			baseUrl: `${base}/openai/v1`,
			env: `OPENAI_BASE_URL=${base}/openai/v1${envToken}`,
			code: `client = OpenAI(base_url="${base}/openai/v1"${pyHeaders})`,
		},
		{
			id: "anthropic",
			baseUrl: `${base}/anthropic`,
			env: `ANTHROPIC_BASE_URL=${base}/anthropic${envToken}`,
			code: `client = Anthropic(base_url="${base}/anthropic"${pyHeaders})`,
		},
		{
			id: "gemini",
			baseUrl: `${base}/gemini`,
			env: `GOOGLE_GEMINI_BASE_URL=${base}/gemini${envToken}`,
			code: remote
				? `client = genai.Client(http_options={"base_url": "${base}/gemini", "headers": {"${PROXY_TOKEN_HEADER}": os.environ["${PROXY_TOKEN_ENV}"]}})`
				: `client = genai.Client(http_options={"base_url": "${base}/gemini"})`,
		},
		{
			id: "litellm",
			baseUrl: `${base}/openai/v1`,
			env: `api_base: ${base}/openai/v1`,
			code: [
				"model_list:",
				"  - model_name: gpt-4o",
				"    litellm_params:",
				"      model: openai/gpt-4o",
				`      api_base: ${base}/openai/v1`,
				"      api_key: os.environ/OPENAI_API_KEY",
				...(remote ? ["      extra_headers:", `        ${PROXY_TOKEN_HEADER}: os.environ/${PROXY_TOKEN_ENV}`] : []),
			].join("\n"),
		},
	];
}

/**
 * A random access token, made in the browser: 32 bytes from the platform's
 * cryptographic generator, base64url. It is never sent to Shield360.
 */
export function generateAccessToken(random: (bytes: Uint8Array) => Uint8Array = (b) => globalThis.crypto.getRandomValues(b)): string {
	const bytes = random(new Uint8Array(32));
	let binary = "";
	bytes.forEach((b) => {
		binary += String.fromCharCode(b);
	});
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// SHIELD: the hosted proxy (proxy.shield360.ai). The proxy key is part of the
// base URL; apps send their own provider key as usual and nothing else.

export const HOSTED_PROXY_KEY_PLACEHOLDER = "<proxy-key>";

/** One hosted proxy key, as GET /api/collector/proxy-keys lists it. */
export type HostedProxyKeyRow = {
	id: string;
	name: string;
	prefix: string;
	createdBy: string;
	createdAt: string;
	lastUsedAt: string | null;
	expiresAt: string | null;
	revokedAt: string | null;
};

export type HostedProxyKeyStatus = "active" | "revoked" | "expired";

export function hostedKeyStatus(row: Pick<HostedProxyKeyRow, "revokedAt" | "expiresAt">, now = Date.now()): HostedProxyKeyStatus {
	if (row.revokedAt) return "revoked";
	if (row.expiresAt && new Date(row.expiresAt).getTime() <= now) return "expired";
	return "active";
}

/** The base every provider path hangs off: <hosted url>/t/<key>. */
export function hostedBase(url: string, key: string | null): string {
	return `${url.replace(/\/+$/, "")}/t/${key || HOSTED_PROXY_KEY_PLACEHOLDER}`;
}

/** Base URLs, environment and code for apps using the hosted proxy. */
export function hostedAppSnippets(url: string, key: string | null): AppSnippet[] {
	const base = hostedBase(url, key);
	return [
		{
			id: "openai",
			baseUrl: `${base}/openai/v1`,
			env: `OPENAI_BASE_URL=${base}/openai/v1`,
			code: `client = OpenAI(base_url="${base}/openai/v1")`,
		},
		{
			id: "anthropic",
			baseUrl: `${base}/anthropic`,
			env: `ANTHROPIC_BASE_URL=${base}/anthropic`,
			code: `client = Anthropic(base_url="${base}/anthropic")`,
		},
		{
			id: "gemini",
			baseUrl: `${base}/gemini`,
			env: `GOOGLE_GEMINI_BASE_URL=${base}/gemini`,
			code: `client = genai.Client(http_options={"base_url": "${base}/gemini"})`,
		},
		{
			id: "litellm",
			baseUrl: `${base}/openai/v1`,
			env: `api_base: ${base}/openai/v1`,
			code: [
				"model_list:",
				"  - model_name: gpt-4o",
				"    litellm_params:",
				"      model: openai/gpt-4o",
				`      api_base: ${base}/openai/v1`,
				"      api_key: os.environ/OPENAI_API_KEY",
			].join("\n"),
		},
	];
}
