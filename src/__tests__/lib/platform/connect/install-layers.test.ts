/**
 * SHIELD: install everything — every layer in order, its state from the live
 * facts (never "not installed" for what could not be checked), and commands
 * that carry this deployment's URL and environment but never a key.
 */
import { INSTALL_LAYER_IDS, KEY_PAGES, installLayers, installProgress } from "@/lib/platform/connect/install-layers";
import { KUBERNETES_CHART_VERSION } from "@/lib/platform/connect/kubernetes-install";
import { UNREAD_SETUP_FACTS, type SetupFacts } from "@/lib/platform/connect/setup-state";

const now = Date.parse("2026-12-01T12:00:00Z");
const o = { url: "https://app.example.com/", environment: "production" };

const installed: SetupFacts = {
	apps: 3,
	raspApps: 2,
	edgeEnrolled: 2,
	edgeActive: 1,
	computersEnrolled: 4,
	computersReporting: 3,
	controllerHosts: 3,
	controllerReporting: 3,
	controllerAvailable: true,
	hostAgents: 3,
	hostAgentsReporting: 3,
	browserKeys: 1,
	browserKeysUsed: 1,
	codingAgentSessions: 12,
	patchFeed: { version: "2026.11.30", publishedAt: "2026-11-30T00:00:00Z" },
	patchFeedRead: true,
	autoPatch: "monitor",
};
const empty: SetupFacts = {
	...installed,
	apps: 0,
	raspApps: 0,
	edgeEnrolled: 0,
	edgeActive: 0,
	computersEnrolled: 0,
	computersReporting: 0,
	controllerHosts: 0,
	controllerReporting: 0,
	hostAgents: 0,
	hostAgentsReporting: 0,
	browserKeys: 0,
	browserKeysUsed: 0,
	codingAgentSessions: 0,
	patchFeed: null,
};

const stateOf = (facts: SetupFacts) => Object.fromEntries(installLayers(facts, o, now).map((layer) => [layer.id, layer.state]));

it("lists every layer, in the order to install them", () => {
	expect(installLayers(installed, o, now).map((layer) => layer.id)).toEqual([...INSTALL_LAYER_IDS]);
	expect(INSTALL_LAYER_IDS.slice(0, 8)).toEqual(["sdk", "operator", "edge", "hostAgent", "controller", "browser", "patchFeed", "codingAgents"]);
});

it("marks what reports as installed; the operator is always checked by hand", () => {
	expect(stateOf(installed)).toEqual({
		sdk: "done",
		operator: "unchecked",
		edge: "done",
		hostAgent: "done",
		controller: "done",
		browser: "done",
		patchFeed: "done",
		codingAgents: "done",
		collector: "done",
	});
	expect(installProgress(installLayers(installed, o, now))).toEqual({ done: 8, checkable: 8 });
});

it("marks an empty environment as not installed", () => {
	const states = stateOf(empty);
	for (const id of ["sdk", "edge", "hostAgent", "controller", "browser", "patchFeed", "codingAgents", "collector"]) expect(states[id]).toBe("todo");
	expect(installProgress(installLayers(empty, o, now))).toEqual({ done: 0, checkable: 8 });
});

it("tells installed-but-silent apart from not installed", () => {
	const states = stateOf({ ...installed, edgeActive: 0, hostAgentsReporting: 0, controllerReporting: 0, browserKeysUsed: 0, computersReporting: 0 });
	for (const id of ["edge", "hostAgent", "controller", "browser", "collector"]) expect(states[id]).toBe("waiting");
});

it("never calls what it could not read 'not installed'", () => {
	const states = stateOf(UNREAD_SETUP_FACTS);
	for (const id of ["sdk", "edge", "hostAgent", "controller", "browser", "patchFeed", "codingAgents", "collector"]) expect(states[id]).toBe("unknown");
	expect(installProgress(installLayers(UNREAD_SETUP_FACTS, o, now)).done).toBe(0);
});

it("shows the controller as not available where the edition has none, and leaves it out of the count", () => {
	const layers = installLayers({ ...installed, controllerAvailable: false }, o, now);
	expect(layers.find((layer) => layer.id === "controller")?.state).toBe("unavailable");
	expect(installProgress(layers)).toEqual({ done: 7, checkable: 7 });
});

it("flags a stale feed and automatic protection turned off", () => {
	expect(stateOf({ ...installed, patchFeed: { version: "1", publishedAt: "2026-10-01T00:00:00Z" } }).patchFeed).toBe("waiting");
	expect(stateOf({ ...installed, autoPatch: "off" }).patchFeed).toBe("waiting");
});

it("fills the commands with this deployment and environment, never a key", () => {
	const layers = installLayers(installed, o, now);
	const all = layers.flatMap((layer) => layer.snippets.map((snippet) => snippet.code)).join("\n");
	expect(all).toContain("https://app.example.com");
	expect(all).not.toContain("https://app.example.com/ ");
	expect(all).not.toMatch(/s360[ie]_[A-Za-z0-9]{8,}/);
	const controller = layers.find((layer) => layer.id === "controller")!;
	const k8s = controller.snippets.find((snippet) => snippet.id === "controller-kubernetes")!.code;
	expect(k8s).toContain("--set controller.enabled=true");
	expect(k8s).toContain("--set controller.apiKeySecret.name=shield360");
	expect(k8s).toContain(`--version ${KUBERNETES_CHART_VERSION}`);
	expect(k8s).toContain("--reuse-values");
	const docker = controller.snippets.find((snippet) => snippet.id === "controller-docker")!.code;
	expect(docker).toContain("--cap-drop ALL");
	expect(docker).not.toContain("--privileged");
	expect(docker).not.toContain("SYS_ADMIN");
	const operator = layers.find((layer) => layer.id === "operator")!.snippets.map((s) => s.code).join("\n");
	expect(operator).toContain("--set shield360.environment=production");
	expect(operator).toContain("<your API key>");
});

it("names where each key is made", () => {
	const layers = installLayers(installed, o, now);
	expect(layers.find((layer) => layer.id === "hostAgent")?.key).toBe("installKey");
	expect(layers.find((layer) => layer.id === "controller")?.key).toBe("apiKey");
	expect(layers.find((layer) => layer.id === "edge")?.key).toBe("edgeToken");
	expect(KEY_PAGES.apiKey).toBe("/settings/api-keys");
	expect(KEY_PAGES.installKey).toBe("/settings/collection?tab=collectors");
	for (const layer of layers) expect(layer.href.startsWith("/")).toBe(true);
});
