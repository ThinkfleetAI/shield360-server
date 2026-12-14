/**
 * @jest-environment node
 *
 * SHIELD: one-command Kubernetes install — the console's commands for the
 * published chart: the key only ever as $SHIELD360_API_KEY in a Secret where
 * the chart reads it, the agents only when asked, each option the chart's own
 * value, several languages quoted so neither the shell nor Helm splits them,
 * and nothing that is not a Kubernetes name.
 */
import { DEFAULT_KUBERNETES_INSTALL, KUBERNETES_CHART, kubernetesInstallSnippets, kubernetesName } from "@/lib/platform/connect/kubernetes-install";

const O = { url: "https://app.shield360.ai/", environment: "production" };
const run = (over: Partial<typeof DEFAULT_KUBERNETES_INSTALL>) => {
	const [key, install, check] = kubernetesInstallSnippets(O, { ...DEFAULT_KUBERNETES_INSTALL, ...over });
	return { key: key.code, install: install.code, check: check.code };
};

it("installs the agents with logs, metrics and cost by default, reading the key from a Secret in the release namespace", () => {
	const { key, install, check } = run({ clusterName: "prod-east" });
	expect(key).toContain("export SHIELD360_API_KEY=<your API key>");
	expect(key).toContain('kubectl -n shield360-system create secret generic shield360 --from-literal=api-key="$SHIELD360_API_KEY"');
	expect(install).toContain(`helm upgrade --install shield360 ${KUBERNETES_CHART}`);
	expect(install).toContain("--set shield360.endpoint=https://app.shield360.ai \\");
	expect(install).toContain("--set systemLogs.enabled=true");
	expect(install).toContain("--set systemLogs.clusterName=prod-east");
	expect(install).toContain("--set systemLogs.node.kubeletStats=true");
	expect(install).toContain("--set systemLogs.clusterEvents.resourceRequests=true");
	expect(install).not.toContain("tetragon");
	expect(install.trim().endsWith("\\")).toBe(false);
	expect(check).toBe("kubectl -n shield360-system get pods");
});

it("leaves the agents out when nothing is collected, and stores the key in each traced namespace", () => {
	const { key, install } = run({ logs: false, metrics: false, cost: false, instrument: [{ namespace: "orders", languages: ["nodejs"] }] });
	expect(install).not.toContain("systemLogs");
	expect(install).toContain("--set injectNamespaces.orders=nodejs");
	expect(key).toContain("kubectl -n orders create secret");
	expect(key).not.toContain("kubectl -n shield360-system create secret");
});

it("quotes several languages, adds Tetragon only when asked, and drops what is not a Kubernetes name", () => {
	const { install, key } = run({ runtimeSecurity: true, instrument: [{ namespace: "billing", languages: ["python", "java"] }, { namespace: "Bad Name; rm", languages: ["nodejs"] }] });
	expect(install).toContain("--set 'injectNamespaces.billing=python\\,java'");
	expect(install).toContain("--set systemLogs.node.tetragon.enabled=true");
	expect(install).not.toContain("Bad");
	expect(key).not.toContain("rm");
	expect(install).toContain("--set systemLogs.clusterName='<cluster name>'");
	expect(kubernetesName(" orders ")).toBe("orders");
	expect(kubernetesName("-x")).toBeNull();
});
