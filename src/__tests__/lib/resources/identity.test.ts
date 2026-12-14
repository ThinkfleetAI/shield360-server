/**
 * @jest-environment node
 *
 * SHIELD: resource merging — identity per resource type from OpenTelemetry
 * semantic conventions; fragments sharing a strong identifier merge; a name
 * alone merges only when it is unique and the cloud agrees; conflicting
 * values are kept with their sources; the result does not depend on order.
 */
import { environmentOf, identify, mergeAttributes, mergeFragments, sourcesOf, type Fragment, type ResourceSource } from "@/lib/resources/identity";

const frag = (attrs: Record<string, string>, sources: ResourceSource[] = ["collector"], lastSeen = "2026-11-09T10:00:00.000Z"): Fragment => ({ attrs, sources, lastSeen });

describe("identify", () => {
	it("names a pod by k8s.pod.uid, weakly by cluster, namespace and name", () => {
		expect(identify("pod", { "k8s.pod.uid": "u1", "k8s.pod.name": "web-1", "k8s.namespace.name": "shop", "k8s.cluster.name": "c1" })).toMatchObject({
			strong: ["k8s.pod.uid=u1"],
			weak: "pod=c1/shop/web-1",
			label: "web-1",
		});
		expect(identify("pod", { "k8s.pod.name": "web-1" })).toBeNull();
	});

	it("names a container by container.id, weakly by pod uid and container name", () => {
		expect(identify("container", { "container.id": "abc123456789xyz", "k8s.pod.uid": "u1", "k8s.container.name": "app" })).toMatchObject({
			strong: ["container.id=abc123456789xyz"],
			weak: "container=u1/app",
			label: "app",
		});
	});

	it("names a host by host.id, then node uid, then cluster and node, weakly by host.name", () => {
		expect(identify("host", { "host.id": "i-0abc", "host.name": "Web-01" })).toMatchObject({ strong: ["host.id=i-0abc"], weak: "host.name=web-01", label: "Web-01" });
		expect(identify("host", { "k8s.node.name": "n1", "k8s.cluster.name": "c1" })).toMatchObject({ strong: ["k8s.node=c1/n1"], weak: "host.name=n1" });
		// A node name without its cluster is only a name.
		expect(identify("host", { "k8s.node.name": "n1" })).toMatchObject({ strong: [], weak: "host.name=n1" });
		expect(identify("host", { "host.name": "web-01", "cloud.provider": "AWS", "cloud.account.id": "123" })!.context).toEqual({ provider: "aws", account: "123" });
	});

	it("names a function by cloud.resource_id, faas.id or faas.instance", () => {
		expect(identify("function", { "cloud.resource_id": "arn:aws:lambda:us-east-1:1:function:f", "faas.instance": "i1", "faas.name": "f" })!.strong).toEqual([
			"cloud.resource_id=arn:aws:lambda:us-east-1:1:function:f",
			"faas.instance=i1",
		]);
		expect(identify("function", { "faas.name": "f", "cloud.region": "us-east-1" })).toMatchObject({ strong: [], weak: "faas.name=us-east-1/f" });
	});

	it("names a service by namespace, name and environment, never an unknown_service", () => {
		expect(identify("service", { "service.name": "checkout", "service.namespace": "shop", "deployment.environment": "production" })!.strong).toEqual(["service=shop/checkout/production"]);
		expect(identify("service", { "service.name": "checkout" })!.strong).toEqual(["service=/checkout/default"]);
		expect(identify("service", { "service.name": "unknown_service:node" })).toBeNull();
		expect(environmentOf({ "deployment.environment": "local" })).toBe("default");
	});

	it("names a process by host, pid and start time; pid and host alone are weak", () => {
		expect(identify("process", { "host.id": "h1", "process.pid": "42", "process.creation.time": "2026-11-09T09:00:00Z" })!.strong).toEqual(["process=host.id=h1/42/2026-11-09T09:00:00Z"]);
		expect(identify("process", { "host.name": "web-01", "process.pid": "42" })).toMatchObject({ strong: [], weak: "process=web-01/42" });
	});
});

describe("sourcesOf", () => {
	it("tells the sources apart by their own markers", () => {
		expect(sourcesOf({ "telemetry.sdk.name": "shield360" })).toEqual(["sdk"]);
		expect(sourcesOf({ "shield360.telemetry.source": "ebpf", "telemetry.sdk.name": "shield360" })).toEqual(["ebpf"]);
		expect(sourcesOf({ "log.source": "tetragon" })).toEqual(["ebpf"]);
		expect(sourcesOf({ "telemetry.sdk.name": "shield360-edge" })).toEqual(["edge"]);
		expect(sourcesOf({ "shield360.source": "browser", "telemetry.sdk.name": "x" })).toEqual(["browser"]);
		expect(sourcesOf({ "shield360.collector.id": "c-1", "telemetry.sdk.name": "opentelemetry" })).toEqual(["device"]);
		expect(sourcesOf({}, ["github.com/open-telemetry/opentelemetry-collector-contrib/receiver/kubeletstatsreceiver"])).toEqual(["kubernetes"]);
		expect(sourcesOf({}, ["github.com/open-telemetry/opentelemetry-collector-contrib/receiver/hostmetricsreceiver/internal/scraper/cpuscraper", "x/kubeletstatsreceiver"])).toEqual([
			"collector",
			"kubernetes",
		]);
		expect(sourcesOf({})).toEqual(["collector"]);
	});
});

describe("mergeFragments", () => {
	it("merges fragments that share a strong identifier, transitively", () => {
		const resources = mergeFragments("host", [
			frag({ "host.id": "m-1", "host.name": "web-01" }, ["collector"]),
			frag({ "host.id": "m-1", "host.name": "web-01.corp.example.com", "k8s.node.uid": "nu-1" }, ["device"]),
			frag({ "k8s.node.uid": "nu-1", "k8s.node.name": "web-01.corp.example.com" }, ["kubernetes"]),
		]);
		expect(resources).toHaveLength(1);
		expect(resources[0]).toMatchObject({ id: "host:host.id=m-1", sources: ["collector", "kubernetes", "device"], names: ["web-01", "web-01.corp.example.com"], fragments: 3, matchedByName: false });
	});

	it("keeps resources with different strong identifiers apart, whatever their names", () => {
		const resources = mergeFragments("host", [frag({ "host.id": "a", "host.name": "web-01" }), frag({ "host.id": "b", "host.name": "web-01" })]);
		expect(resources.map((r) => r.id).sort()).toEqual(["host:host.id=a", "host:host.id=b"]);
	});

	it("never merges a name alone across clouds", () => {
		const resources = mergeFragments("host", [
			frag({ "host.name": "web-01", "cloud.provider": "aws", "cloud.account.id": "1" }),
			frag({ "host.name": "web-01", "cloud.provider": "azure", "cloud.account.id": "sub-1" }),
		]);
		expect(resources).toHaveLength(2);
	});

	it("joins a name-only fragment to the one resource with that name", () => {
		const resources = mergeFragments("host", [frag({ "host.id": "m-1", "host.name": "web-01", "cloud.provider": "aws" }, ["collector"]), frag({ "host.name": "web-01" }, ["sdk"])]);
		expect(resources).toHaveLength(1);
		expect(resources[0]).toMatchObject({ sources: ["sdk", "collector"], matchedByName: true, ambiguous: false });
	});

	it("does not join a name-only fragment whose cloud disagrees", () => {
		const resources = mergeFragments("host", [frag({ "host.id": "m-1", "host.name": "web-01", "cloud.provider": "aws" }), frag({ "host.name": "web-01", "cloud.provider": "gcp" }, ["sdk"])]);
		expect(resources).toHaveLength(2);
	});

	it("keeps a name-only fragment apart, and says so, when two resources have the name", () => {
		const resources = mergeFragments("host", [frag({ "host.id": "a", "host.name": "web-01" }), frag({ "host.id": "b", "host.name": "web-01" }), frag({ "host.name": "web-01" }, ["sdk"])]);
		expect(resources).toHaveLength(3);
		const weak = resources.find((r) => r.id === "host:host.name=web-01")!;
		expect(weak).toMatchObject({ ambiguous: true, sources: ["sdk"] });
		expect(resources.filter((r) => r.id !== weak.id).every((r) => !r.matchedByName)).toBe(true);
	});

	it("merges name-only fragments of the same name and cloud with each other", () => {
		const resources = mergeFragments("host", [frag({ "host.name": "web-01" }, ["sdk"]), frag({ "host.name": "WEB-01" }, ["collector"])]);
		expect(resources).toHaveLength(1);
		expect(resources[0].sources).toEqual(["sdk", "collector"]);
	});

	it("merges a pod's kubelet and Edge fragments: uid first, the Edge's namespace and name by a unique match", () => {
		const resources = mergeFragments("pod", [
			frag({ "k8s.pod.uid": "u1", "k8s.pod.name": "web-1", "k8s.namespace.name": "shop" }, ["kubernetes"]),
			frag({ "k8s.pod.uid": "u1", "k8s.pod.name": "web-1", "k8s.namespace.name": "shop", "service.name": "web" }, ["sdk"]),
			frag({ "k8s.pod.name": "web-1", "k8s.namespace.name": "shop", "host.name": "web-1" }, ["edge"]),
			frag({ "k8s.pod.uid": "u2", "k8s.pod.name": "web-2", "k8s.namespace.name": "shop" }, ["kubernetes"]),
		]);
		expect(resources).toHaveLength(2);
		const pod = resources.find((r) => r.id === "pod:k8s.pod.uid=u1")!;
		expect(pod).toMatchObject({ sources: ["sdk", "kubernetes", "edge"], services: ["web"], matchedByName: true });
	});

	it("does not depend on the order fragments arrive in", () => {
		const list = [
			frag({ "host.id": "m-1", "host.name": "web-01" }, ["collector"], "2026-11-09T10:00:00.000Z"),
			frag({ "host.name": "web-01" }, ["sdk"], "2026-11-09T10:01:00.000Z"),
			frag({ "host.id": "m-2", "host.name": "db-01" }, ["collector"], "2026-11-09T09:00:00.000Z"),
			frag({ "host.id": "m-1", "host.name": "web-01.corp" }, ["device"], "2026-11-09T09:30:00.000Z"),
		];
		const once = mergeFragments("host", list);
		expect(mergeFragments("host", [...list].reverse())).toEqual(once);
		expect(mergeFragments("host", [list[2], list[0], list[3], list[1]])).toEqual(once);
		expect(once.map((r) => r.id)).toEqual(["host:host.id=m-1", "host:host.id=m-2"]);
	});

	it("leaves out fragments that describe no resource of the type", () => {
		expect(mergeFragments("pod", [frag({ "host.name": "web-01" })])).toEqual([]);
	});
});

describe("mergeAttributes", () => {
	it("shows a conflicting value beside each source that sent it, rather than picking one", () => {
		const resources = mergeFragments("host", [
			frag({ "host.id": "m-1", "host.name": "web-01", "os.type": "linux" }, ["collector"]),
			frag({ "host.id": "m-1", "host.name": "web-01.corp.example.com", "os.type": "linux" }, ["device"]),
		]);
		const attrs = resources[0].attributes;
		expect(attrs.find((a) => a.key === "host.name")).toEqual({
			key: "host.name",
			conflict: true,
			values: [
				{ value: "web-01", sources: ["collector"] },
				{ value: "web-01.corp.example.com", sources: ["device"] },
			],
		});
		expect(attrs.find((a) => a.key === "os.type")).toEqual({ key: "os.type", conflict: false, values: [{ value: "linux", sources: ["collector", "device"] }] });
		// Identifying attributes come first.
		expect(attrs[0].key).toBe("host.id");
	});

	it("keeps only what describes the type: a node's pods are not its conflicts", () => {
		const resources = mergeFragments("host", [
			frag({ "k8s.node.name": "n1", "k8s.cluster.name": "c1", "k8s.pod.name": "web-1" }, ["kubernetes"]),
			frag({ "k8s.node.name": "n1", "k8s.cluster.name": "c1", "k8s.pod.name": "web-2" }, ["kubernetes"]),
		]);
		expect(resources[0].attributes.map((a) => a.key)).toEqual(["k8s.cluster.name", "k8s.node.name"]);
	});

	it("never shows a sensitive key, and cuts long values", () => {
		const attrs = mergeAttributes([frag({ "process.command_line": "app --token=abc", "api.key": "k", "auth.token": "t", "host.name": "x".repeat(400) })]);
		expect(attrs.map((a) => a.key)).toEqual(["host.name"]);
		expect(attrs[0].values[0].value).toHaveLength(256);
	});
});
