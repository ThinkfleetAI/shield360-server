import { fetchPublic, fetchableUrl, isBlockedAddress, LinkFetchError, resolvePublic, type Resolver, type Transport, type TransportRequest } from "@/lib/security/email-safety/fetcher";
import { clearLookupCaches, domainAge, readLandingPage, registrationDate } from "@/lib/security/email-safety/lookups";

const dnsOf = (table: Record<string, string[]>): Resolver => async (host) => {
	const rows = table[host];
	if (!rows) throw new Error("NXDOMAIN");
	return rows.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
};
const failure = async (p: Promise<unknown>) => {
	try {
		await p;
		return "none";
	} catch (e) {
		return e instanceof LinkFetchError ? e.failure : "other";
	}
};

describe("email safety: hardened fetcher", () => {
	it("refuses private, loopback, link-local, metadata and IPv4-in-IPv6 addresses", () => {
		for (const ip of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "172.16.0.1", "169.254.169.254", "100.64.0.1", "::1", "fe80::1", "::ffff:127.0.0.1", "fd00:ec2::254", "0.0.0.0"]) expect(isBlockedAddress(ip)).toBe(true);
		expect(isBlockedAddress("93.184.216.34")).toBe(false);
	});
	it("refuses a name when any of its answers is internal", async () => {
		expect(await failure(resolvePublic("mixed.example", dnsOf({ "mixed.example": ["93.184.216.34", "10.0.0.5"] })))).toBe("blocked_address");
		expect(await failure(resolvePublic("metadata.google.internal", dnsOf({})))).toBe("blocked_address");
		expect(await failure(resolvePublic("169.254.169.254", dnsOf({})))).toBe("blocked_address");
	});
	it("strips the query, fragment and credentials, and allows only http(s) on 80/443", () => {
		expect(fetchableUrl("https://a.example/p?token=1#x")?.toString()).toBe("https://a.example/p");
		expect(fetchableUrl("https://u:p@a.example/")).toBeNull();
		expect(fetchableUrl("ftp://a.example/")).toBeNull();
		expect(fetchableUrl("http://a.example:8080/")).toBeNull();
	});
	it("connects to the address it checked (no second resolution) and never sends the query", async () => {
		const seen: TransportRequest[] = [];
		let calls = 0;
		const resolve: Resolver = async () => {
			calls++;
			// A rebinding server would answer internal the second time.
			return [{ address: calls === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 }];
		};
		const transport: Transport = async (req) => {
			seen.push(req);
			return { status: 200, location: null, contentType: "text/html", body: "<title>Hi</title>" };
		};
		const page = await fetchPublic("https://shop.example/a?email=jane@acme.com", { resolve, transport });
		expect(calls).toBe(1);
		expect(seen[0].address).toBe("93.184.216.34");
		expect(seen[0].url.search).toBe("");
		expect(page.finalUrl.toString()).toBe("https://shop.example/a");
	});
	it("checks every redirect hop and refuses one to an internal address", async () => {
		const transport: Transport = async (req) =>
			req.url.hostname === "short.example" ? { status: 302, location: "http://internal.example/admin", contentType: "", body: "" } : { status: 200, location: null, contentType: "text/html", body: "" };
		const resolve = dnsOf({ "short.example": ["93.184.216.34"], "internal.example": ["10.1.2.3"] });
		expect(await failure(fetchPublic("https://short.example/x", { resolve, transport }))).toBe("blocked_address");
	});
	it("stops after the redirect limit", async () => {
		const transport: Transport = async (req) => ({ status: 301, location: `https://loop.example${req.url.pathname}x`, contentType: "", body: "" });
		expect(await failure(fetchPublic("https://loop.example/", { resolve: dnsOf({ "loop.example": ["93.184.216.34"] }), transport, maxHops: 3 }))).toBe("too_many_redirects");
	});
	it("refuses a redirect to another scheme", async () => {
		const transport: Transport = async () => ({ status: 302, location: "file:///etc/passwd", contentType: "", body: "" });
		expect(await failure(fetchPublic("https://a.example/", { resolve: dnsOf({ "a.example": ["93.184.216.34"] }), transport }))).toBe("bad_url");
	});
});

describe("email safety: lookups", () => {
	beforeEach(() => clearLookupCaches());
	it("reads an RDAP registration date and sends only the registrable domain", async () => {
		expect(registrationDate({ events: [{ eventAction: "registration", eventDate: "2026-11-15T00:00:00Z" }] })?.toISOString()).toBe("2026-11-15T00:00:00.000Z");
		const urls: string[] = [];
		const transport: Transport = async (req) => {
			urls.push(req.url.toString());
			return { status: 200, location: null, contentType: "application/rdap+json", body: JSON.stringify({ events: [{ eventAction: "registration", eventDate: "2026-11-15T00:00:00Z" }] }) };
		};
		const age = await domainAge("login.new-domain.example", { resolve: dnsOf({ "rdap.org": ["93.184.216.34"] }), transport }, new Date("2026-11-19T00:00:00Z"));
		expect(age.ageDays).toBe(4);
		expect(urls).toEqual(["https://rdap.org/domain/new-domain.example"]);
	});
	it("reads a landing page as text: title, password field, where forms post, what it imitates", () => {
		const page = readLandingPage('<html><head><title>Sign in to your Microsoft account</title><link rel="icon" href="https://cdn.example/fav.ico"></head><form action="https://collect.evil.example/p"><input type="password"></form><script>alert(1)</script>', new URL("https://login-ms.top/"), 2);
		expect(page).toMatchObject({ finalHost: "login-ms.top", asksPassword: true, formHosts: ["collect.evil.example"], impersonates: "microsoft", hops: 2 });
	});
});
