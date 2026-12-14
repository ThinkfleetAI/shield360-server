/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import ServiceMap, { edgeWidth } from "@/components/(playground)/apm/service-map";
import ServicesPage from "@/components/(playground)/apm/services-page";
import * as en from "@/constants/messages/en";

// SHIELD: APM — the service map.

const map = {
	range: "1h",
	nodes: [
		{ id: "service:web", kind: "service", label: "web", agentKey: "aaaaaaaaaaaaaaaa", perSecond: 2, errorRate: 0, p95: 120 },
		{ id: "service:checkout", kind: "service", label: "checkout", agentKey: "bbbbbbbbbbbbbbbb", perSecond: 1, errorRate: 0.08, p95: 300 },
		{ id: "database:postgresql", kind: "database", label: "postgresql", perSecond: null, errorRate: null, p95: null },
	],
	edges: [
		{ source: "service:web", target: "service:checkout", perSecond: 1, errorRate: 0.08, p95: 300 },
		{ source: "service:checkout", target: "database:postgresql", perSecond: 3, errorRate: 0, p95: 12 },
	],
};

beforeEach(() => {
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: map }) })) as unknown as typeof fetch;
});

it("draws services, a database and their calls, and links a selected service to its app", async () => {
	await act(async () => {
		render(<ServiceMap />);
	});
	expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe("/api/telemetry/services/map?range=1h");
	const checkout = screen.getByRole("button", { name: /^checkout,/ });
	expect(screen.getByRole("button", { name: /^postgresql/ })).toBeTruthy();
	fireEvent.click(checkout);
	expect(checkout.getAttribute("aria-pressed")).toBe("true");
	// SHIELD: workspace isolation — the app page is Security's; the service opens its traces.
	expect(screen.getByText(en.APM_OPEN_APP_TRACES("checkout")).closest("a")!.getAttribute("href")).toBe("/logs/traces?services=checkout");
});

it("makes busier edges thicker, within bounds", () => {
	expect(edgeWidth(0)).toBe(1);
	expect(edgeWidth(100)).toBeGreaterThan(edgeWidth(1));
	expect(edgeWidth(1e9)).toBe(8);
});

it("switches the Services page between the list and the map", async () => {
	global.fetch = jest.fn(async (url: string) => ({
		ok: true,
		json: async () => ({ data: String(url).includes("/map") ? map : { range: "1h", services: [] } }),
	})) as unknown as typeof fetch;
	await act(async () => {
		render(<ServicesPage />);
	});
	expect(screen.getByText(en.APM_EMPTY)).toBeTruthy();
	await act(async () => {
		fireEvent.click(screen.getByText(en.APM_VIEW_MAP));
	});
	expect(screen.getByRole("group", { name: en.APM_MAP_TITLE })).toBeTruthy();
});

// SHIELD: service map from the host — host-only edges and services.
it("draws host-only connections dashed with their connection count, and offers the SDK for a service without one", async () => {
	const withHost = {
		...map,
		nodes: [
			...map.nodes.map((n) => ({ ...n, sources: ["traces"] })),
			{ id: "service:billing", kind: "service", label: "billing", perSecond: null, errorRate: null, p95: null, sources: ["ebpf"], runtime: "go", telemetry: "none" },
			{ id: "external:public:443", kind: "external", label: ":443", public: true, perSecond: null, errorRate: null, p95: null, sources: ["ebpf"] },
		],
		edges: [
			{ ...map.edges[0], sources: ["traces", "ebpf"], connections: 3 },
			map.edges[1],
			{ source: "service:checkout", target: "service:billing", perSecond: 0, errorRate: 0, p95: null, sources: ["ebpf"], connections: 4, protocol: "http" },
			{ source: "service:billing", target: "external:public:443", perSecond: 0, errorRate: 0, p95: null, sources: ["ebpf"], connections: 1 },
		],
	};
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: withHost }) })) as unknown as typeof fetch;
	await act(async () => {
		render(<ServiceMap />);
	});
	expect(screen.getByText(en.APM_MAP_CONNECTIONS(4))).toBeTruthy();
	expect(screen.getByText(en.APM_MAP_EBPF_ONLY)).toBeTruthy();
	expect(screen.getByRole("button", { name: /^Internet :443/ })).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: /^billing/ }));
	const cta = screen.getByTestId("map-upgrade-sdk");
	expect(cta.textContent).toContain(en.APM_MAP_NO_SDK("billing"));
	expect(screen.getByText(en.APM_MAP_UPGRADE_SDK("Go")).closest("a")!.getAttribute("href")).toBe("https://docs.shield360.ai/latest/sdk/go-overview");
	fireEvent.click(screen.getByText(en.CHART_SHOW_TABLE));
	expect(screen.getAllByText(en.APM_MAP_SOURCE_LABELS.both).length).toBe(1);
	expect(screen.getAllByText(en.APM_MAP_SOURCE_LABELS.ebpf).length).toBe(2);
});
