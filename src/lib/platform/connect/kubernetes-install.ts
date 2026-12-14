/**
 * SHIELD: one-command Kubernetes install — the exact commands for the
 * published Helm chart (deploy/operator/chart/shield360-operator) with what
 * the person picked: auto-instrumented namespaces, and the node and cluster
 * agents with logs, node and pod metrics, compute cost and Tetragon runtime
 * security. Pure: no key ever appears, it is read from SHIELD360_API_KEY into
 * a Secret the chart only references.
 */
import { KUBERNETES_SECRET, shellQuote } from "@/lib/platform/connect/snippets";

/** The published chart and the version the console installs. */
export const KUBERNETES_CHART = "oci://ghcr.io/shield360-ai/charts/shield360-operator";
export const KUBERNETES_CHART_VERSION = "0.6.0";
export const KUBERNETES_RELEASE_NAMESPACE = "shield360-system";

export const KUBERNETES_LANGUAGES = ["nodejs", "python", "java", "dotnet", "sdk"] as const;
export type KubernetesLanguage = (typeof KUBERNETES_LANGUAGES)[number];

export type KubernetesInstall = {
	/** k8s.cluster.name on every record. */
	clusterName: string;
	/** Container logs, the node journal and cluster events (the node and cluster agents). */
	logs: boolean;
	/** Pod and node CPU and memory from the kubelet. Needs the agents. */
	metrics: boolean;
	/** Pod requests and limits and node capacity, for Costs → Compute. Needs the agents. */
	cost: boolean;
	/** Tetragon process and policy events (Tetragon must be installed). Needs the agents. */
	runtimeSecurity: boolean;
	/** Namespaces whose new pods get the SDK, with their languages. */
	instrument: { namespace: string; languages: KubernetesLanguage[] }[];
};

export const DEFAULT_KUBERNETES_INSTALL: KubernetesInstall = {
	clusterName: "",
	logs: true,
	metrics: true,
	cost: true,
	runtimeSecurity: false,
	instrument: [],
};

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
/** A Kubernetes name the command may contain, or null. */
export const kubernetesName = (value: string): string | null => {
	const v = value.trim();
	return DNS_LABEL.test(v) ? v : null;
};

const trimUrl = (url: string) => url.replace(/\/+$/, "");

/** Whether any agent (DaemonSet and cluster Deployment) is asked for: logs are their base. */
export const agentsWanted = (k: KubernetesInstall): boolean => k.logs || k.metrics || k.cost || k.runtimeSecurity;

export type KubernetesSnippet = { id: string; language: string; code: string };

/** The commands, in order: the key as a Secret where it is read, the install, and a check. */
export function kubernetesInstallSnippets(o: { url: string; environment: string }, k: KubernetesInstall): KubernetesSnippet[] {
	const ns = KUBERNETES_RELEASE_NAMESPACE;
	const instrument = k.instrument
		.map((i) => ({ namespace: kubernetesName(i.namespace), languages: Array.from(new Set(i.languages.filter((l) => (KUBERNETES_LANGUAGES as readonly string[]).includes(l)))) }))
		.filter((i): i is { namespace: string; languages: KubernetesLanguage[] } => !!i.namespace && i.languages.length > 0);
	const agents = agentsWanted(k);
	const cluster = kubernetesName(k.clusterName) ?? "<cluster name>";
	const secretIn = (namespace: string) => `kubectl -n ${namespace} create secret generic ${KUBERNETES_SECRET} --from-literal=api-key="$SHIELD360_API_KEY" --dry-run=client -o yaml | kubectl apply -f -`;

	const key = [
		"export SHIELD360_API_KEY=<your API key>",
		`kubectl create namespace ${ns} --dry-run=client -o yaml | kubectl apply -f -`,
		...(agents ? [secretIn(ns)] : []),
		...instrument.map((i) => secretIn(i.namespace)),
	];

	const sets = [
		`--set shield360.endpoint=${shellQuote(trimUrl(o.url))}`,
		`--set shield360.environment=${shellQuote(o.environment)}`,
		`--set apiKey.existingSecret=${KUBERNETES_SECRET}`,
		// Helm splits --set on commas, so several languages are escaped and quoted.
		...instrument.map((i) => (i.languages.length > 1 ? `--set 'injectNamespaces.${i.namespace}=${i.languages.join("\\,")}'` : `--set injectNamespaces.${i.namespace}=${i.languages[0]}`)),
		...(agents
			? [
					"--set systemLogs.enabled=true",
					`--set systemLogs.clusterName=${shellQuote(cluster)}`,
					...(k.metrics ? ["--set systemLogs.node.kubeletStats=true"] : []),
					...(k.cost ? ["--set systemLogs.clusterEvents.resourceRequests=true"] : []),
					...(k.runtimeSecurity ? ["--set systemLogs.node.tetragon.enabled=true"] : []),
				]
			: []),
	];
	const install = [`helm upgrade --install shield360 ${KUBERNETES_CHART} \\`, `  --version ${KUBERNETES_CHART_VERSION} --namespace ${ns} \\`, ...sets.map((s, i) => `  ${s}${i < sets.length - 1 ? " \\" : ""}`)].join("\n");

	return [
		{ id: "k8s-key", language: "bash", code: key.join("\n") },
		{ id: "k8s-install", language: "bash", code: install },
		{ id: "k8s-check", language: "bash", code: `kubectl -n ${ns} get pods` },
	];
}
