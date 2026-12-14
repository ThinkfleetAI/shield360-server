/**
 * SHIELD: OS package inventory — the controller's `os_inventory` report is
 * untrusted: malformed targets and packages are dropped, everything is
 * bounded, and what is kept becomes package records in the OS ecosystem.
 */
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { MAX_PACKAGES_PER_TARGET, MAX_PACKAGES_TOTAL, MAX_TARGETS, osInventoryEvents, parseOsInventory } from "@/lib/security/os-packages/inventory";

const target = (over: Record<string, unknown> = {}) => ({
	target: "fairlyfam-web",
	ecosystem: "debian:13",
	packages: [
		{ name: "openssl", version: "3.5.7-1~deb13u3" },
		{ name: "glibc", version: "2.41-12+deb13u4" },
	],
	...over,
});

describe("parseOsInventory", () => {
	it("keeps well-formed targets and packages", () => {
		expect(parseOsInventory([target()])).toEqual([
			{
				app: "fairlyfam-web",
				ecosystem: "debian:13",
				packages: [
					{ name: "openssl", version: "3.5.7-1~deb13u3" },
					{ name: "glibc", version: "2.41-12+deb13u4" },
				],
			},
		]);
	});

	it("is empty for an absent or malformed report", () => {
		expect(parseOsInventory(undefined)).toEqual([]);
		expect(parseOsInventory({ target: "x" })).toEqual([]);
		expect(parseOsInventory("debian")).toEqual([]);
	});

	it("drops targets with a bad name, an unknown ecosystem or no packages", () => {
		expect(parseOsInventory([target({ target: "bad\nname" })])).toEqual([]);
		expect(parseOsInventory([target({ target: "'; DROP TABLE x" })])).toEqual([]);
		expect(parseOsInventory([target({ ecosystem: "npm" })])).toEqual([]);
		expect(parseOsInventory([target({ ecosystem: "debian" })])).toEqual([]);
		expect(parseOsInventory([target({ packages: "openssl" })])).toEqual([]);
		expect(parseOsInventory([target({ packages: [] })])).toEqual([]);
	});

	it("drops malformed and repeated packages", () => {
		const [t] = parseOsInventory([
			target({
				packages: [
					{ name: "zlib", version: "1.3.2-r1" },
					{ name: "zlib", version: "1.3.2-r1" },
					{ name: "evil'name", version: "1.0" },
					{ name: "ok", version: "1.0\n2" },
					{ name: "x".repeat(200), version: "1.0" },
					{ name: 7, version: "1.0" },
					null,
				],
				ecosystem: "alpine:v3.24",
			}),
		]);
		expect(t.packages).toEqual([{ name: "zlib", version: "1.3.2-r1" }]);
	});

	it("bounds targets and packages", () => {
		const many = Array.from({ length: MAX_TARGETS + 5 }, (_, i) => target({ target: `app-${i}` }));
		expect(parseOsInventory(many)).toHaveLength(MAX_TARGETS);
		const big = Array.from({ length: MAX_PACKAGES_PER_TARGET + 10 }, (_, i) => ({ name: `p${i}`, version: "1.0" }));
		expect(parseOsInventory([target({ packages: big })])[0].packages).toHaveLength(MAX_PACKAGES_PER_TARGET);
		const targets = Array.from({ length: 20 }, (_, i) => target({ target: `app-${i}`, packages: big }));
		const total = parseOsInventory(targets).reduce((n, t) => n + t.packages.length, 0);
		expect(total).toBe(MAX_PACKAGES_TOTAL);
	});
});

describe("osInventoryEvents", () => {
	it("writes each package as a package record of its app", () => {
		const events = osInventoryEvents(parseOsInventory([target()]), new Date("2026-11-24T12:00:00Z"));
		expect(events).toHaveLength(2);
		expect(events[0]).toEqual({
			name: COLLECTOR_EVENTS.raspComponent,
			time: "2026-11-24T12:00:00.000Z",
			attrs: {
				"shield360.rasp.app": "fairlyfam-web",
				"shield360.rasp.component.ecosystem": "debian:13",
				"shield360.rasp.component.name": "openssl",
				"shield360.rasp.component.version": "3.5.7-1~deb13u3",
			},
		});
	});
});
