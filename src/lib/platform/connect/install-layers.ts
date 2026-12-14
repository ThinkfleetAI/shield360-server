/**
 * SHIELD: install everything — every protection layer Shield360 has, in the
 * order to install them, with its live state in the current environment (from
 * readSetupFacts), the page that shows it in detail, where its key is made and
 * the command to install it. Pure and client-safe: the commands carry this
 * deployment's URL and environment, never a key; each key is made in the
 * console's own key flow and pasted by the person.
 */
import type { SetupFacts } from "@/lib/platform/connect/setup-state";
import { SETUP_TABS, setupTabLink } from "@/lib/platform/connect/setup-links";
import { setupSnippets, type SetupSnippet } from "@/lib/platform/connect/setup-guides";
import { KUBERNETES_CHART, KUBERNETES_CHART_VERSION, KUBERNETES_RELEASE_NAMESPACE } from "@/lib/platform/connect/kubernetes-install";
import { KUBERNETES_SECRET, shellQuote } from "@/lib/platform/connect/snippets";
import { COLLECTION_LINKS } from "@/lib/platform/collector/collection-links";
import { BROWSER_PATH } from "@/lib/platform/browser-rum/shared";
import { BROWSER_KEY_PLACEHOLDER, scriptSnippet } from "@/components/(playground)/browser-rum/snippets";
import { EDGE_INSTANCES_PATH } from "@/lib/security/waf-rasp-links";
import { VULNERABILITIES_PATH, vulnerabilitiesHref } from "@/lib/security/vulnerabilities/links";

export const INSTALL_LAYER_IDS = ["sdk", "operator", "edge", "hostAgent", "controller", "browser", "patchFeed", "codingAgents", "collector"] as const;
export type InstallLayerId = (typeof INSTALL_LAYER_IDS)[number];

/**
 * done: installed and reporting. waiting: installed, not reporting yet (or
 * switched off). todo: not installed here. unknown: could not be checked (the
 * role does not reach it, or the read failed). unavailable: not in this
 * edition. unchecked: Shield360 cannot see it; the row says how to check.
 */
export type InstallLayerState = "done" | "waiting" | "todo" | "unknown" | "unavailable" | "unchecked";

/** The key a layer needs, and the console page where it is made. */
export type InstallKeyKind = "apiKey" | "installKey" | "edgeToken" | "browserKey" | null;

export type InstallLayer = {
	id: InstallLayerId;
	state: InstallLayerState;
	/** The numbers the row's sentence uses: [installed, reporting] or [count]. */
	counts: number[];
	/** The page that shows the layer in detail. */
	href: string;
	key: InstallKeyKind;
	/** The guide under https://docs.shield360.ai. */
	docsPath: string;
	snippets: SetupSnippet[];
};

export const DOCS_BASE = "https://docs.shield360.ai";

/** Where each key is made. */
export const KEY_PAGES: Record<Exclude<InstallKeyKind, null>, string> = {
	apiKey: "/settings/api-keys",
	installKey: COLLECTION_LINKS.collectors,
	edgeToken: EDGE_INSTANCES_PATH,
	browserKey: "/settings/browser-keys",
};

/**
 * The releases the Kubernetes commands install. The controller needs a
 * release with the OS inventory (after 0.11.0); the host agent runs from the
 * shield360 CLI image.
 */
export const CONTROLLER_IMAGE_TAG = "0.12.0";
export const CLI_IMAGE_TAG = "0.4.0";
/** The Secret the host agent's install key is read from. */
export const INSTALL_KEY_SECRET = "shield360-install-key";
/** A protection feed older than this is reported as not arriving. */
export const FEED_STALE_MS = 14 * 24 * 3_600_000;

export type InstallOptions = { url: string; environment: string };

const trimUrl = (url: string) => url.replace(/\/+$/, "");
const NS = KUBERNETES_RELEASE_NAMESPACE;
const HELM = `helm upgrade --install shield360 ${KUBERNETES_CHART} --version ${KUBERNETES_CHART_VERSION} -n ${NS} --reuse-values \\`;
const lines = (rows: string[]) => rows.map((row, i) => `  ${row}${i < rows.length - 1 ? " \\" : ""}`).join("\n");

function operatorSnippets(o: InstallOptions): SetupSnippet[] {
	return [
		{
			id: "operator-key",
			language: "bash",
			code: [
				"export SHIELD360_API_KEY=<your API key>",
				`kubectl create namespace ${NS} --dry-run=client -o yaml | kubectl apply -f -`,
				`for ns in ${NS} <app namespace>; do`,
				`  kubectl -n "$ns" create secret generic ${KUBERNETES_SECRET} --from-literal=api-key="$SHIELD360_API_KEY" --dry-run=client -o yaml | kubectl apply -f -`,
				"done",
			].join("\n"),
		},
		{
			id: "operator-install",
			language: "bash",
			code: [
				`helm upgrade --install shield360 ${KUBERNETES_CHART} --version ${KUBERNETES_CHART_VERSION} -n ${NS} \\`,
				lines([`--set shield360.endpoint=${shellQuote(trimUrl(o.url))}`, `--set shield360.environment=${shellQuote(o.environment)}`, `--set apiKey.existingSecret=${KUBERNETES_SECRET}`, "--set injectNamespaces.<app namespace>=auto"]),
			].join("\n"),
		},
		{ id: "operator-check", language: "bash", code: `kubectl -n ${NS} get pods` },
	];
}

function hostAgentSnippets(o: InstallOptions): SetupSnippet[] {
	return [
		{
			id: "host-agent-kubernetes",
			language: "bash",
			code: [
				`kubectl -n ${NS} create secret generic ${INSTALL_KEY_SECRET} --from-literal=install-key=<install key>`,
				HELM,
				lines(["--set hostAgent.enabled=true", `--set hostAgent.image.tag=${CLI_IMAGE_TAG}`, `--set hostAgent.url=${shellQuote(trimUrl(o.url))}`, `--set hostAgent.installKeySecret.name=${INSTALL_KEY_SECRET}`]),
			].join("\n"),
		},
		{
			id: "host-agent-linux",
			language: "bash",
			code: [`sudo SHIELD360_INSTALL_KEY=<install key> shield360 collector host-agent enroll --url ${shellQuote(trimUrl(o.url))}`, "sudo shield360 collector host-agent install"].join("\n"),
		},
	];
}

function controllerSnippets(o: InstallOptions): SetupSnippet[] {
	const url = shellQuote(trimUrl(o.url));
	return [
		{
			id: "controller-kubernetes",
			language: "bash",
			code: [HELM, lines(["--set controller.enabled=true", `--set controller.image.tag=${CONTROLLER_IMAGE_TAG}`, `--set controller.url=${url}`, `--set controller.apiKeySecret.name=${KUBERNETES_SECRET}`])].join("\n"),
		},
		{
			id: "controller-docker",
			language: "bash",
			code: [
				"docker run -d --name shield360-controller --restart unless-stopped \\",
				lines([
					"--pid host --read-only --tmpfs /tmp",
					"--cap-drop ALL --cap-add BPF --cap-add PERFMON --cap-add SYS_PTRACE --cap-add DAC_READ_SEARCH --cap-add KILL --cap-add NET_ADMIN",
					"--security-opt seccomp=unconfined --security-opt no-new-privileges",
					`-e SHIELD360_URL=${url}`,
					"-e SHIELD360_API_KEY=<your API key>",
					`-e SHIELD360_ENVIRONMENT=${shellQuote(o.environment)}`,
					"-e SHIELD360_API_LISTEN=127.0.0.1:4321",
					`ghcr.io/shield360-ai/shield360-controller:${CONTROLLER_IMAGE_TAG}`,
				]),
			].join("\n"),
		},
	];
}

function edgeSnippets(o: InstallOptions): SetupSnippet[] {
	return [
		{
			id: "edge-docker",
			language: "bash",
			code: [
				"docker run -d --name shield360-edge -p 8080:8080 \\",
				lines([
					`-e SHIELD360_URL=${shellQuote(trimUrl(o.url))}`,
					"-e SHIELD360_API_KEY=<the app's API key>",
					"-e SHIELD360_EDGE_ENROLLMENT_TOKEN=<s360e_ token>",
					'-v "$PWD/edge.yaml:/etc/shield360-edge/edge.yaml:ro"',
					"-v shield360-edge-cache:/var/lib/shield360-edge",
					"--read-only --security-opt no-new-privileges:true",
					"123456789012.dkr.ecr.us-east-2.amazonaws.com/shield360-selfhosted:edge-latest",
				]),
			].join("\n"),
		},
	];
}

const browserSnippets = (o: InstallOptions): SetupSnippet[] => [{ id: "browser-script", language: "html", code: scriptSnippet(BROWSER_KEY_PLACEHOLDER, trimUrl(o.url)) }];

function collectorSnippets(o: InstallOptions): SetupSnippet[] {
	return [
		{ id: "collector-install-cli", language: "bash", code: `curl -fsSL ${trimUrl(o.url)}/api/cli/install-cli.sh | sh` },
		{ id: "collector-enroll", language: "bash", code: [`SHIELD360_INSTALL_KEY=<install key> shield360 collector enroll --url ${shellQuote(trimUrl(o.url))}`, "sudo shield360 collector install"].join("\n") },
	];
}

const codingSnippets = (): SetupSnippet[] => [{ id: "coding-hooks", language: "bash", code: "shield360 coding install --vendor=claude-code\nshield360 coding install --vendor=cursor" }];

const feedSnippets = (): SetupSnippet[] => [
	{
		id: "feed-self-hosted",
		language: "bash",
		code: ["# Self-hosted only: the Shield360 cloud receives the feed itself.", "SHIELD360_PATCH_FEED_URL=<feed URL>", "SHIELD360_PATCH_FEED_PUBLIC_KEY=<feed public key>"].join("\n"),
	},
];

/** A layer that counts what is installed and what reports. */
function reportingState(installed: number | null, reporting: number | null): InstallLayerState {
	if (installed === null) return "unknown";
	if ((reporting ?? 0) > 0) return "done";
	return installed > 0 ? "waiting" : "todo";
}

function feedState(facts: SetupFacts, now: number): InstallLayerState {
	if (!facts.patchFeedRead) return "unknown";
	if (!facts.patchFeed) return "todo";
	const age = now - new Date(facts.patchFeed.publishedAt).getTime();
	if (!Number.isFinite(age) || age > FEED_STALE_MS || facts.autoPatch === "off") return "waiting";
	return "done";
}

/** Every layer, in the order to install them. */
export function installLayers(facts: SetupFacts, o: InstallOptions, now = Date.now()): InstallLayer[] {
	const sdkState: InstallLayerState = facts.apps === null ? "unknown" : facts.apps > 0 ? "done" : "todo";
	const codingState: InstallLayerState = facts.codingAgentSessions === null ? "unknown" : facts.codingAgentSessions > 0 ? "done" : "todo";
	return [
		{
			id: "sdk",
			state: sdkState,
			counts: [facts.apps ?? 0, facts.raspApps ?? 0],
			href: "/telemetry/services",
			key: "apiKey",
			docsPath: "/latest/sdk/overview",
			snippets: setupSnippets("run", { url: o.url, app: "my-app", environment: o.environment }),
		},
		{
			id: "operator",
			state: "unchecked",
			counts: [],
			href: setupTabLink(SETUP_TABS.guides),
			key: "apiKey",
			docsPath: "/latest/sdk/kubernetes-operator",
			snippets: operatorSnippets(o),
		},
		{
			id: "edge",
			state: reportingState(facts.edgeEnrolled, facts.edgeActive),
			counts: [facts.edgeEnrolled ?? 0, facts.edgeActive ?? 0],
			href: EDGE_INSTANCES_PATH,
			key: "edgeToken",
			docsPath: "/latest/shield360/edge",
			snippets: edgeSnippets(o),
		},
		{
			id: "hostAgent",
			state: reportingState(facts.hostAgents, facts.hostAgentsReporting),
			counts: [facts.hostAgents ?? 0, facts.hostAgentsReporting ?? 0],
			href: "/security/hosts",
			key: "installKey",
			docsPath: "/latest/shield360/host-agent",
			snippets: hostAgentSnippets(o),
		},
		{
			id: "controller",
			state: facts.controllerAvailable ? reportingState(facts.controllerHosts, facts.controllerReporting) : "unavailable",
			counts: [facts.controllerHosts ?? 0, facts.controllerReporting ?? 0],
			href: vulnerabilitiesHref("os"),
			key: "apiKey",
			docsPath: "/latest/shield360/controller",
			snippets: controllerSnippets(o),
		},
		{
			id: "browser",
			state: reportingState(facts.browserKeys, facts.browserKeysUsed),
			counts: [facts.browserKeys ?? 0, facts.browserKeysUsed ?? 0],
			href: BROWSER_PATH,
			key: "browserKey",
			docsPath: "/latest/sdk/web-overview",
			snippets: browserSnippets(o),
		},
		{
			id: "patchFeed",
			state: feedState(facts, now),
			counts: [],
			href: VULNERABILITIES_PATH,
			key: null,
			docsPath: "/latest/shield360/virtual-patching",
			snippets: feedSnippets(),
		},
		{
			id: "codingAgents",
			state: codingState,
			counts: [facts.codingAgentSessions ?? 0],
			href: "/agents",
			key: "installKey",
			docsPath: "/latest/shield360/coding-agents/setup-and-configure",
			snippets: codingSnippets(),
		},
		{
			id: "collector",
			state: reportingState(facts.computersEnrolled, facts.computersReporting),
			counts: [facts.computersEnrolled ?? 0, facts.computersReporting ?? 0],
			href: "/visibility/computers",
			key: "installKey",
			docsPath: "/latest/shield360/install#cli-and-endpoint-collector",
			snippets: collectorSnippets(o),
		},
	];
}

/** How many layers report as done, of those Shield360 can check here. */
export function installProgress(layers: readonly Pick<InstallLayer, "state">[]): { done: number; checkable: number } {
	const checkable = layers.filter((layer) => layer.state !== "unavailable" && layer.state !== "unchecked");
	return { done: checkable.filter((layer) => layer.state === "done").length, checkable: checkable.length };
}
