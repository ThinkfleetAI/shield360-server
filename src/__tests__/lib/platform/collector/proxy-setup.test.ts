// SHIELD: the AI proxy panel's snippets and the access token it generates.
import {
	PROXY_KEY_PLACEHOLDER,
	PROXY_LOCAL_BASE,
	PROXY_TOKEN_HEADER,
	PROXY_TOKEN_PLACEHOLDER,
	appSnippets,
	buildCommand,
	composeSnippet,
	dockerRunCommand,
	enrolCommand,
	generateAccessToken,
	kubernetesManifest,
	kubernetesSecretCommand,
} from "@/lib/platform/collector/proxy-setup";
import { parseAllDocuments } from "yaml";

const BASE = "https://s360.example.com";
const KEY = "s360i_abc";

describe("proxy setup snippets", () => {
	it("enrols with the key in the environment, never as an argument", () => {
		expect(enrolCommand("macos", BASE, KEY)).toBe(`SHIELD360_INSTALL_KEY=${KEY} shield360 proxy enroll --url ${BASE}`);
		expect(enrolCommand("linux", BASE, null)).toContain(PROXY_KEY_PLACEHOLDER);
		const windows = enrolCommand("windows", BASE, KEY);
		expect(windows).toContain(`$env:SHIELD360_INSTALL_KEY = "${KEY}"`);
		expect(windows).toContain(`shield360 proxy enroll --url ${BASE}`);
		expect(windows).not.toContain(`--install-key ${KEY}`);
	});

	it("fills the container snippets with the URL, key and token", () => {
		for (const snippet of [dockerRunCommand(BASE, KEY, "tok123"), composeSnippet(BASE, KEY, "tok123"), kubernetesSecretCommand(BASE, KEY, "tok123")]) {
			expect(snippet).toContain(BASE);
			expect(snippet).toContain(KEY);
			expect(snippet).toContain("SHIELD360_PROXY_ACCESS_TOKEN");
			expect(snippet).toContain("tok123");
		}
		expect(dockerRunCommand(BASE, null, null)).toContain(PROXY_TOKEN_PLACEHOLDER);
		expect(dockerRunCommand(BASE, null, null)).toContain(PROXY_KEY_PLACEHOLDER);
		expect(dockerRunCommand(BASE, KEY, "t")).toContain("/var/lib/shield360-proxy");
	});

	it("points apps at the local proxy without a token", () => {
		const local = appSnippets("local");
		expect(local.map((s) => s.id)).toEqual(["openai", "anthropic", "gemini", "litellm"]);
		expect(local[0].baseUrl).toBe(`${PROXY_LOCAL_BASE}/openai/v1`);
		expect(local[1].baseUrl).toBe(`${PROXY_LOCAL_BASE}/anthropic`);
		expect(local[2].baseUrl).toBe(`${PROXY_LOCAL_BASE}/gemini`);
		expect(local[3].code).toContain(`api_base: ${PROXY_LOCAL_BASE}/openai/v1`);
		for (const s of local) expect(`${s.env}${s.code}`).not.toContain(PROXY_TOKEN_HEADER);
	});

	it("sends the token from the environment in container mode", () => {
		for (const s of appSnippets("container")) {
			expect(s.baseUrl).toContain("<proxy-host>:8787");
			expect(`${s.env}\n${s.code}`).toContain(PROXY_TOKEN_HEADER);
			expect(s.code).toContain("SHIELD360_PROXY_ACCESS_TOKEN");
		}
	});
});

describe("generateAccessToken", () => {
	it("is 32 random bytes, base64url, from the platform generator", () => {
		const random = jest.fn((bytes: Uint8Array) => {
			bytes.fill(0xfb);
			return bytes;
		});
		const token = generateAccessToken(random);
		expect(random).toHaveBeenCalledTimes(1);
		expect(random.mock.calls[0][0]).toHaveLength(32);
		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(token).not.toMatch(/[+/=]/);
	});

	it("differs each time with the real generator", () => {
		const { webcrypto } = require("crypto");
		const random = (b: Uint8Array) => webcrypto.getRandomValues(b);
		expect(generateAccessToken(random)).not.toBe(generateAccessToken(random));
	});
});

// SHIELD: no step needs the (private) source repository.
describe("proxy container image and manifest", () => {
	it("builds the image from the CLI this server serves, with the proxy's entrypoint and state directory", () => {
		const cmd = buildCommand(BASE);
		expect(cmd.split("\n")[0]).toBe("docker build -t shield360-proxy:local - <<'EOF'");
		expect(cmd).toContain(`curl -fsSL ${BASE}/api/cli/install-cli.sh | SHIELD360_INSTALL_DIR=/usr/local/bin sh`);
		expect(cmd).toContain('ENTRYPOINT ["shield360", "proxy", "serve", "--listen", "0.0.0.0:8787", "--allow-remote"]');
		expect(cmd).toContain("USER 65532:65532");
		expect(cmd.trimEnd().endsWith("EOF")).toBe(true);
		expect(cmd).not.toMatch(/deploy\//);
	});

	it("applies a Deployment and Service written out in full", () => {
		const lines = kubernetesManifest().split("\n");
		expect(lines[0]).toBe("kubectl apply -f - <<'EOF'");
		expect(lines[lines.length - 1]).toBe("EOF");
		const docs = parseAllDocuments(lines.slice(1, -1).join("\n")).map((d) => d.toJS());
		expect(docs.map((d) => d.kind)).toEqual(["Deployment", "Service"]);
		const container = docs[0].spec.template.spec.containers[0];
		expect(container.envFrom).toEqual([{ secretRef: { name: "shield360-proxy" } }]);
		expect(container.securityContext.readOnlyRootFilesystem).toBe(true);
		expect(container.readinessProbe.httpGet.path).toBe("/healthz");
	});
});
