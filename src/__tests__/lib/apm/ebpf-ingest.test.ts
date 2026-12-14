import { MAX_HOST_SERVICES, MAX_SERVICE_CONNECTIONS, destinationOf, isPrivateAddress, parseHostServices, parseServiceConnections } from "@/lib/apm/ebpf-ingest";

// SHIELD: service map from the host — the poll's untrusted fields, coerced.

const now = new Date("2026-11-03T12:00:00.000Z");
const ctx = { clusterId: "prod", instanceId: "ctl-1", nodeName: "node-a", now };

describe("addresses", () => {
	it("keeps private, loopback, link-local and CGNAT addresses; anything else is public", () => {
		for (const ip of ["10.0.0.1", "172.16.4.4", "192.168.1.1", "127.0.0.1", "169.254.1.1", "100.64.0.9", "fd00::1", "::1", "fe80::1"]) expect(isPrivateAddress(ip)).toBe(true);
		for (const ip of ["8.8.8.8", "172.32.0.1", "2001:db8::1", "999.1.1.1", "public", "x'; DROP"]) expect(isPrivateAddress(ip)).toBe(false);
		expect(destinationOf("52.4.4.4")).toBe("public");
		expect(destinationOf(42)).toBe("public");
	});
});

describe("host services", () => {
	it("coerces fields, strips control characters, keeps the executable's base name and private listeners", () => {
		const [row] = parseHostServices(
			[{ workload_key: "w\u0000k", service_name: "orders\n", language_runtime: "Node.JS", exe_name: "/opt/app/bin/server --token=x", telemetry: "maybe", listen: [{ ip: "0.0.0.0", port: 80 }, { ip: "8.8.8.8", port: 53 }, { ip: "10.0.0.5", port: 70000 }], processes: -1, first_seen: "bad" }],
			ctx
		);
		expect(row).toMatchObject({ workload_key: "wk", service_name: "orders", language_runtime: "node.js", exe_name: "server --token=x", telemetry: "", listen_ips: ["0.0.0.0"], listen_ports: [80], processes: 0, first_seen: "2026-11-03 12:00:00" });
	});

	it("drops rows without a workload, duplicates, and anything past the cap", () => {
		const many = Array.from({ length: MAX_HOST_SERVICES + 5 }, (_, i) => ({ workload_key: `w${i}` }));
		expect(parseHostServices([...many.slice(0, 2), { workload_key: "w0" }, {}, null], ctx)).toHaveLength(2);
		expect(parseHostServices(many, ctx)).toHaveLength(MAX_HOST_SERVICES);
		expect(parseHostServices("nope", ctx)).toEqual([]);
	});

	it("refuses a time more than a day away", () => {
		expect(parseHostServices([{ workload_key: "w", last_seen: "2020-01-01 00:00:00" }], ctx)[0].last_seen).toBe("2026-11-03 12:00:00");
	});
});

describe("connections", () => {
	it("needs a source, a port and observations; stamps the window", () => {
		const rows = parseServiceConnections(
			[
				{ src_workload_key: "a", src_service: "a", dst_ip: "10.0.0.9", dst_port: 5432, protocol: "postgresql", observations: 3, peak: 2 },
				{ src_workload_key: "a", dst_ip: "10.0.0.9", dst_port: 0, observations: 3 },
				{ src_workload_key: "a", dst_ip: "10.0.0.9", dst_port: 80, observations: 0 },
				{ src_workload_key: "a", dst_ip: "10.0.0.9", dst_port: 80, observations: 1.5 },
			],
			{ start: "2026-11-03 11:59:00", end: "2026-11-03 12:00:00", samples: 4 },
			ctx
		);
		expect(rows).toEqual([
			expect.objectContaining({ window_start: "2026-11-03 11:59:00", window_end: "2026-11-03 12:00:00", src_service: "a", dst_ip: "10.0.0.9", dst_port: 5432, protocol: "postgresql", observations: 3, peak: 2, samples: 4 }),
		]);
	});

	it("caps the list and never keeps a start after the end", () => {
		const many = Array.from({ length: MAX_SERVICE_CONNECTIONS + 1 }, (_, i) => ({ src_workload_key: "a", dst_ip: "10.0.0.1", dst_port: 1 + (i % 60000), observations: 1 }));
		expect(parseServiceConnections(many, {}, ctx)).toHaveLength(MAX_SERVICE_CONNECTIONS);
		const [row] = parseServiceConnections([many[0]], { start: "2026-11-03 12:30:00", end: "2026-11-03 12:00:00" }, ctx);
		expect(row.window_start).toBe(row.window_end);
	});
});
