/**
 * SHIELD: Edge setup — the edge.yaml and commands Settings → Edge hands out.
 */
import { parse } from "yaml";
import { EDGE_SETUP_DEFAULTS, edgeConfigYaml, edgeDockerCommand, edgeEnrollCommand, edgeSetupProblems } from "@/lib/platform/edge/setup";

const SERVER = "https://app.shield360.ai";
const JWK = { kty: "OKP", crv: "Ed25519", x: "abc", kid: "k1" };

describe("edgeSetupProblems", () => {
	it("accepts the defaults", () => {
		expect(edgeSetupProblems(EDGE_SETUP_DEFAULTS)).toEqual([]);
	});

	it.each([
		["app", { app: "" }],
		["app", { app: "-starts-with-dash" }],
		["app", { app: "has space" }],
		["app", { app: "a\nlisten: :1" }],
		["upstream", { upstream: "localhost:3000" }],
		["upstream", { upstream: "ftp://host" }],
		["upstream", { upstream: "http://user:pw@host" }],
		["upstream", { upstream: "http://host/\nx: 1" }],
		["port", { port: 0 }],
		["port", { port: 70000 }],
		["port", { port: 9901 }],
		["port", { port: Number.NaN }],
	])("refuses a bad %s", (problem, change) => {
		expect(edgeSetupProblems({ ...EDGE_SETUP_DEFAULTS, ...change })).toEqual([problem]);
	});
});

describe("edgeConfigYaml", () => {
	it("is one route to the app with WAF and runtime protection in the chosen mode", () => {
		const doc = parse(edgeConfigYaml({ server: SERVER, app: "checkout", upstream: "http://app:3000", port: 8443, mode: "block" }));
		expect(doc).toEqual({
			listen: ":8443",
			admin_listen: ":9901",
			shield360: { url: SERVER, cache_dir: "./edge-cache" },
			routes: [{ name: "web", upstream: "http://app:3000", app: "checkout", rasp: { mode: "block" }, waf: { enabled: true, mode: "block" } }],
		});
	});

	it("quotes values, so YAML-looking input stays a string", () => {
		const doc = parse(edgeConfigYaml({ server: SERVER, app: "a.b_c-1", upstream: "http://host:3000/#x: y", port: 8080, mode: "monitor" }));
		expect(doc.routes[0].upstream).toBe("http://host:3000/#x: y");
		expect(Object.keys(doc)).toEqual(["listen", "admin_listen", "shield360", "routes"]);
	});
});

describe("commands", () => {
	it("enroll pins the public key and leaves the secrets as placeholders", () => {
		const text = edgeEnrollCommand("linux", JWK);
		expect(text).toContain(`export SHIELD360_CONFIG_PUBLIC_KEY='${JSON.stringify(JWK)}'`);
		expect(text).toContain("export SHIELD360_API_KEY=<app-api-key>");
		expect(text).toContain("export SHIELD360_EDGE_ENROLLMENT_TOKEN=<enrollment-token>");
		expect(text).toContain("shield360-edge enroll --config edge.yaml");
	});

	it("uses a placeholder when the key could not be read, and PowerShell syntax on Windows", () => {
		expect(edgeEnrollCommand("linux", null)).toContain("SHIELD360_CONFIG_PUBLIC_KEY='<config-public-key>'");
		const ps = edgeEnrollCommand("windows", { ...JWK, kid: "it's" });
		expect(ps).toContain(`"kid":"it''s"`);
		expect(ps).toContain('$env:SHIELD360_EDGE_ENROLLMENT_TOKEN = "<enrollment-token>"');
	});

	it("docker passes the public key, the port and a pinned version when there is one", () => {
		const text = edgeDockerCommand({ server: SERVER, port: 9000, image: "ghcr.io/thinkfleetai/shield360-edge", version: "1.0.0", publicKey: JWK });
		expect(text).toContain("-p 9000:9000");
		expect(text).toContain(`SHIELD360_CONFIG_PUBLIC_KEY='${JSON.stringify(JWK)}'`);
		expect(text).toContain("ghcr.io/thinkfleetai/shield360-edge:1.0.0");
		expect(edgeDockerCommand({ server: SERVER, port: 8080, image: "img", version: "sha-abc" })).toContain("img:latest");
		expect(edgeDockerCommand({ server: SERVER, port: 8080, image: "img", tagPrefix: "edge-", version: "1.0.2" })).toContain("img:edge-1.0.2");
		expect(edgeDockerCommand({ server: SERVER, port: 8080, image: "img", tagPrefix: "edge-" })).toContain("img:edge-latest");
	});
});
