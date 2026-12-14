/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import * as en from "@/constants/messages/en";
import type { KubeOverview, KubePod } from "@/lib/infrastructure/shared";

// SHIELD: infrastructure — the Kubernetes tab lists nodes, namespaces,
// workloads and pods, narrows pods by namespace or workload, opens a pod's
// detail through the URL, and says how to send metrics when there are none.

const mockReplace = jest.fn();
let mockQuery = new URLSearchParams();
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: mockReplace }),
	usePathname: () => "/telemetry/kubernetes",
	useSearchParams: () => mockQuery,
}));
let mockLoad: unknown = { state: "loading" };
jest.mock("@/components/(playground)/alerts/parts", () => ({
	...jest.requireActual("@/components/(playground)/alerts/parts"),
	useAlertsData: () => [mockLoad, jest.fn(), jest.fn()],
}));

import KubernetesPage, { filterPods } from "@/components/(playground)/infrastructure/kubernetes-page";
import { queryWithTarget, targetFromQuery } from "@/components/(playground)/infrastructure/entity-detail";

const pod = (name: string, namespace: string, workload: string | null, reporting = true): KubePod => ({
	uid: `${namespace}/${name}`,
	name,
	namespace,
	node: "node-a",
	cluster: "",
	workload: workload ? { kind: "Deployment", name: workload, inferred: false } : null,
	cpuCores: 0.25,
	memoryBytes: 64e6,
	lastSeen: "2026-11-03T11:59:00.000Z",
	reporting,
});

const overview = (pods: KubePod[]): KubeOverview => ({
	range: "1h",
	clusters: [],
	nodes: pods.length ? [{ name: "node-a", cluster: "", cpuCores: 1, memory: 0.5, memoryBytes: 1e9, disk: 0.2, pods: pods.length, lastSeen: null, reporting: true }] : [],
	namespaces: [
		{ name: "shop", pods: 2, workloads: 1, cpuCores: 0.5, memoryBytes: 128e6 },
		{ name: "ops", pods: 1, workloads: 0, cpuCores: 0.25, memoryBytes: 64e6 },
	],
	workloads: [{ namespace: "shop", kind: "Deployment", name: "web", inferred: false, pods: 2, cpuCores: 0.5, memoryBytes: 128e6 }],
	pods,
	truncated: false,
});

beforeEach(() => {
	mockReplace.mockReset();
	mockQuery = new URLSearchParams();
});

it("narrows pods to a namespace and opens a pod's detail through the URL", () => {
	mockLoad = { state: "ready", data: overview([pod("web-1", "shop", "web"), pod("web-2", "shop", "web"), pod("agent-x", "ops", null)]) };
	render(<KubernetesPage />);
	expect(screen.getByText("agent-x")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: new RegExp(en.KUBE_VIEW_LABELS.namespaces) }));
	fireEvent.click(screen.getByRole("button", { name: "shop" }));
	expect(screen.queryByText("agent-x")).toBeNull();
	expect(screen.getByText(en.KUBE_FILTER_NAMESPACE("shop"))).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "web-1" }));
	expect(mockReplace).toHaveBeenCalledWith("/telemetry/kubernetes?pod=shop%2Fweb-1", { scroll: false });
});

it("says how to send Kubernetes metrics when none arrived", () => {
	mockLoad = { state: "ready", data: overview([]) };
	render(<KubernetesPage />);
	expect(screen.getByText(en.KUBE_EMPTY)).toBeTruthy();
	expect(screen.getByRole("link", { name: new RegExp(en.INFRA_DETAIL_DOCS_LINK) }).getAttribute("href")).toContain("#send-kubernetes-metrics");
});

it("filters pods by workload and search text", () => {
	const pods = [pod("web-1", "shop", "web"), pod("api-1", "shop", "api"), pod("agent-x", "ops", null)];
	expect(filterPods(pods, { workload: "shop/web" }, "", "").map((p) => p.name)).toEqual(["web-1"]);
	expect(filterPods(pods, {}, "OPS", "").map((p) => p.name)).toEqual(["agent-x"]);
});

it("reads and writes the detail target in the query string, refusing a bad namespace", () => {
	expect(targetFromQuery(new URLSearchParams("pod=shop/web-1"))).toEqual({ kind: "pod", name: "web-1", namespace: "shop" });
	expect(targetFromQuery(new URLSearchParams("host=web-1"))).toEqual({ kind: "host", name: "web-1" });
	expect(targetFromQuery(new URLSearchParams("pod=Bad_NS/x"))).toBeNull();
	expect(queryWithTarget(new URLSearchParams("range=6h&host=a"), { kind: "node", name: "n1" }, "events")).toBe("range=6h&node=n1&detailTab=events");
	expect(queryWithTarget(new URLSearchParams("range=6h&pod=a/b&detailTab=logs"), null)).toBe("range=6h");
});
