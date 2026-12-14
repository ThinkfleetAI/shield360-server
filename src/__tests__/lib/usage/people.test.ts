/**
 * @jest-environment node
 *
 * SHIELD: usage metering — one monitored person per person. The collector,
 * the browser extension and the AI gateway report the same person
 * differently; the count merges them and never counts someone known by email
 * twice.
 */
import { countPeople, normaliseEmail, type ActivityObservation } from "@/lib/usage/people";

const obs = (o: Partial<ActivityObservation>): ActivityObservation => ({
	tenantId: "cfg_a",
	source: "machine",
	deviceId: "dev_1",
	userName: "",
	hostName: "",
	...o,
});

describe("normaliseEmail", () => {
	it("trims, lower-cases, drops mailto: and +tags", () => {
		expect(normaliseEmail("  Ryan.Rader@Contoso.COM ")).toBe("ryan.rader@contoso.com");
		expect(normaliseEmail("mailto:ryan@contoso.com")).toBe("ryan@contoso.com");
		expect(normaliseEmail("ryan+chatgpt@contoso.com")).toBe("ryan@contoso.com");
	});

	it("is null for anything that is not an email", () => {
		expect(normaliseEmail("rrader")).toBeNull();
		expect(normaliseEmail("CONTOSO\\rrader")).toBeNull();
		expect(normaliseEmail("host:browser:1234")).toBeNull();
		expect(normaliseEmail("@contoso.com")).toBeNull();
		expect(normaliseEmail("+x@contoso.com")).toBeNull();
		expect(normaliseEmail(undefined)).toBeNull();
	});
});

describe("countPeople", () => {
	it("one person on a laptop, a browser and the gateway is one person", () => {
		const count = countPeople(
			[
				obs({ source: "machine", deviceId: "m1", userName: "rrader", hostName: "Ryans-MacBook.local" }),
				obs({ source: "browser", deviceId: "b1", userName: "Ryan.Rader@contoso.com", hostName: "browser:abc" }),
				obs({ source: "gateway", deviceId: "proxykey_1", userName: "ryan.rader+cli@contoso.com" }),
			],
			[{ tenantId: "cfg_a", userName: "rrader", email: "ryan.rader@contoso.com" }]
		);
		expect(count).toEqual({ total: 1, bySource: { machine: 1, browser: 1, gateway: 1 }, unattributed: 0 });
	});

	it("an OS account matches the one email person with that name, without a directory", () => {
		const count = countPeople(
			[obs({ userName: "CONTOSO\\ryanrader", hostName: "pc-1" }), obs({ source: "browser", deviceId: "b1", userName: "ryan.rader@contoso.com" })],
			[]
		);
		expect(count.total).toBe(1);
	});

	it("an account two email people could be stays its own person", () => {
		const count = countPeople(
			[
				obs({ userName: "jsmith", hostName: "pc-1" }),
				obs({ source: "browser", deviceId: "b1", userName: "j.smith@contoso.com" }),
				obs({ source: "browser", deviceId: "b2", userName: "jsmith@fabrikam.com" }),
			],
			[]
		);
		expect(count.total).toBe(3);
	});

	it("the same account on two machines, or in two environments, is one person", () => {
		const count = countPeople(
			[
				obs({ userName: "rrader", hostName: "laptop" }),
				obs({ userName: "RRADER", hostName: "desktop", deviceId: "m2" }),
				obs({ tenantId: "cfg_b", userName: "rrader", hostName: "laptop", deviceId: "m3" }),
			],
			[]
		);
		expect(count.total).toBe(1);
	});

	it("a directory link only applies in its own environment", () => {
		const count = countPeople(
			[obs({ tenantId: "cfg_b", userName: "admin", hostName: "srv" }), obs({ source: "browser", deviceId: "b1", userName: "ceo@contoso.com" })],
			[{ tenantId: "cfg_a", userName: "admin", email: "ceo@contoso.com" }]
		);
		expect(count.total).toBe(2);
	});

	it("a nameless machine is whoever was named on it, else its own person", () => {
		expect(
			countPeople([obs({ userName: "", hostName: "Laptop.local" }), obs({ userName: "rrader", hostName: "laptop", deviceId: "m2" })], []).total
		).toBe(1);
		const alone = countPeople([obs({ userName: "", hostName: "kiosk" })], []);
		expect(alone).toEqual({ total: 1, bySource: { machine: 1, browser: 0, gateway: 0 }, unattributed: 1 });
	});

	it("a browser with no profile signed in is its own unattributed person", () => {
		const count = countPeople(
			[obs({ source: "browser", deviceId: "b1", hostName: "browser:1" }), obs({ source: "browser", deviceId: "b2", hostName: "browser:2" })],
			[]
		);
		expect(count).toEqual({ total: 2, bySource: { machine: 0, browser: 2, gateway: 0 }, unattributed: 2 });
	});

	it("a gateway call with no user is no one", () => {
		expect(countPeople([obs({ source: "gateway", deviceId: "proxykey_1", hostName: "proxy-pod" })], []).total).toBe(0);
	});

	it("many rows for one person count once; different people count apart", () => {
		const rows = Array.from({ length: 50 }, (_, i) => obs({ source: "browser", deviceId: `b${i % 3}`, userName: `person${i % 5}@contoso.com` }));
		expect(countPeople(rows, []).total).toBe(5);
	});
});
