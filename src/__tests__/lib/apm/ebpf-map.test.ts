import { buildEbpfConnectionsQuery, buildEbpfServicesQuery, mergeEbpfMap, sdkSetupPage, type EbpfConnection, type EbpfService } from "@/lib/apm/ebpf-map";
import type { ServiceMap } from "@/lib/apm/shared";

// SHIELD: service map from the host — the controller's connections merged
// into the trace map, every node and edge labelled with where it came from.

const traced: ServiceMap = {
	range: "1h",
	nodes: [
		{ id: "service:web", kind: "service", label: "web", agentKey: "a", perSecond: 2, errorRate: 0, p95: 120 },
		{ id: "service:orders", kind: "service", label: "orders", agentKey: "b", perSecond: 1, errorRate: 0, p95: 80 },
		{ id: "database:postgresql", kind: "database", label: "postgresql", perSecond: null, errorRate: null, p95: null },
	],
	edges: [
		{ source: "service:web", target: "service:orders", perSecond: 1, errorRate: 0, p95: 80 },
		{ source: "service:orders", target: "database:postgresql", perSecond: 3, errorRate: 0, p95: 5 },
	],
};

const conn = (over: Partial<EbpfConnection>): EbpfConnection => ({ srcService: "orders", dstService: "", dstWorkloadKey: "", dstIp: "10.0.0.9", dstPort: 5432, protocol: "", observations: 4, peak: 2, samples: 4, ...over });
const services: EbpfService[] = [
	{ workloadKey: "k:orders", service: "orders", runtime: "nodejs", telemetry: "sdk", listen: [{ ip: "10.1.0.5", port: 3000, protocol: "http" }] },
	{ workloadKey: "k:billing", service: "billing", runtime: "go", telemetry: "none", listen: [{ ip: "10.2.0.7", port: 8080, protocol: "http" }] },
	{ workloadKey: "k:billing2", service: "billing", runtime: "", telemetry: "none", listen: [{ ip: "0.0.0.0", port: 9090, protocol: "" }] },
];

it("lights a traced edge as seen by both, and keeps trace numbers", () => {
	const m = mergeEbpfMap(traced, services, [conn({ protocol: "postgresql" })]);
	const e = m.edges.find((x) => x.target === "database:postgresql")!;
	expect(e).toMatchObject({ perSecond: 3, sources: ["traces", "ebpf"], connections: 2, protocol: "postgresql" });
	expect(m.edges.find((x) => x.target === "service:orders")!.sources).toEqual(["traces"]);
	expect(m.nodes.find((n) => n.id === "database:postgresql")!.sources).toEqual(["traces", "ebpf"]);
});

it("resolves a destination by another node's listener, adds host-only services with their runtime and no SDK", () => {
	const m = mergeEbpfMap(traced, services, [conn({ dstIp: "10.2.0.7", dstPort: 8080 })]);
	const e = m.edges.find((x) => x.target === "service:billing")!;
	expect(e).toMatchObject({ source: "service:orders", perSecond: 0, sources: ["ebpf"], connections: 2, protocol: "http" });
	expect(m.nodes.find((n) => n.id === "service:billing")).toMatchObject({ sources: ["ebpf"], runtime: "go", telemetry: "none", perSecond: null });
	expect(m.nodes.find((n) => n.id === "service:orders")).toMatchObject({ telemetry: "sdk", runtime: "nodejs" });
});

it("names unresolved private destinations by address, internet ones by port, and skips self calls", () => {
	const m = mergeEbpfMap(traced, services, [
		conn({ dstIp: "10.9.9.9", dstPort: 9000 }),
		conn({ dstIp: "fd00::5", dstPort: 9000 }),
		conn({ dstIp: "public", dstPort: 443, protocol: "https" }),
		conn({ dstService: "orders" }),
	]);
	expect(m.nodes.find((n) => n.id === "external:10.9.9.9:9000")).toMatchObject({ kind: "external", sources: ["ebpf"] });
	expect(m.nodes.find((n) => n.id === "external:[fd00::5]:9000")).toBeTruthy();
	expect(m.nodes.find((n) => n.id === "external:public:443")).toMatchObject({ label: ":443", public: true });
	expect(m.edges.some((e) => e.source === "service:orders" && e.target === "service:orders")).toBe(false);
});

it("leaves the trace map as it was when there is nothing to add", () => {
	const m = mergeEbpfMap(traced, [], []);
	expect(m.edges).toHaveLength(2);
	expect(m.nodes.every((n) => n.sources?.join() === "traces")).toBe(true);
});

it("reads bounded windows with bound times", () => {
	const since = new Date("2026-11-03T11:00:00Z");
	const until = new Date("2026-11-03T12:00:00Z");
	const s = buildEbpfServicesQuery(since, until);
	expect(s.sql).toContain("FROM shield360_host_services FINAL");
	expect(s.params).toEqual({ since: since.getTime() / 1000, until: until.getTime() / 1000 });
	const c = buildEbpfConnectionsQuery(since, until);
	expect(c.sql).toContain("window_end >= toDateTime({since:UInt32})");
	expect(c.sql).toMatch(/LIMIT \d+$/);
});

it("links each runtime to its SDK setup", () => {
	expect(sdkSetupPage("go")).toBe("latest/sdk/go-overview");
	expect(sdkSetupPage("python")).toBe("latest/sdk/zero-code-setup");
	expect(sdkSetupPage(undefined)).toBe("latest/sdk/overview");
});

it("labels a service by the share of its requests OBI traced", () => {
	const { telemetrySourceOf } = jest.requireActual("@/lib/apm/shared") as typeof import("@/lib/apm/shared");
	expect(telemetrySourceOf(10, 0)).toBe("sdk");
	expect(telemetrySourceOf(10, 10)).toBe("ebpf");
	expect(telemetrySourceOf(10, 4)).toBe("both");
	const { buildServicesQuery, EBPF } = jest.requireActual("@/lib/apm/sql") as typeof import("@/lib/apm/sql");
	expect(buildServicesQuery("t", { since: new Date(0), until: new Date(60_000) }).sql).toContain(`countIf(${EBPF}) AS ebpfRequests`);
});
