import {
	assertPublicUrl,
	embeddedIPv4,
	embeddedIPv4Addresses,
	isCloudMetadataAddress,
	isPrivateAddress,
} from "@/lib/platform/connectors/datasource/http/safe-fetch";

describe("IPv4-mapped IPv6 SSRF checks", () => {
	it.each([
		["::ffff:169.254.169.254", "169.254.169.254"],
		["::ffff:a9fe:a9fe", "169.254.169.254"],
		["[::ffff:7f00:1]", "127.0.0.1"],
		["::ffff:0:a00:1", "10.0.0.1"],
		["::ffff:0:1", "0.0.0.1"],
		["64:ff9b::a9fe:a9fe", "169.254.169.254"],
	])("decodes %s", (input, expected) => {
		expect(embeddedIPv4(input)).toBe(expected);
	});

	it("ignores ordinary IPv6 addresses", () => {
		expect(embeddedIPv4("2001:db8::1")).toBeNull();
	});

	it("classifies the hex-mapped forms the URL parser produces", () => {
		const host = new URL("http://[::ffff:169.254.169.254]/").hostname;
		expect(isCloudMetadataAddress(host.replace(/^\[|\]$/g, ""))).toBe(true);
		expect(isPrivateAddress("::ffff:7f00:1")).toBe(true);
		expect(isPrivateAddress("::ffff:a00:1")).toBe(true);
		expect(isPrivateAddress("::ffff:808:808")).toBe(false);
	});

	it("rejects a metadata URL written as a mapped IPv6 literal", async () => {
		await expect(
			assertPublicUrl("http://[::ffff:169.254.169.254]/latest/meta-data", { allowHttp: true })
		).rejects.toThrow();
		await expect(
			assertPublicUrl("http://[::ffff:127.0.0.1]:8123/", { allowHttp: true })
		).rejects.toThrow();
	});
});

describe("IPv6 spellings of internal addresses (SHIELD)", () => {
	it.each([
		["0:0:0:0:0:ffff:a9fe:a9fe", "169.254.169.254"],
		["0000:0000:0000:0000:0000:ffff:7f00:0001", "127.0.0.1"],
		["::ffff:0:169.254.169.254", "169.254.169.254"],
		["64:ff9b::169.254.169.254", "169.254.169.254"],
		["64:ff9b:1::a00:1", "10.0.0.1"],
		["::a9fe:a9fe", "169.254.169.254"],
		["::7f00:1", "127.0.0.1"],
	])("decodes %s", (input, expected) => {
		expect(embeddedIPv4(input)).toBe(expected);
	});

	it.each(["::", "::1", "0:0:0:0:0:0:0:1", "fe80::1", "febf::1", "fc00::1", "fd12:3456::1", "fec0::1"])(
		"treats %s as private",
		(ip) => expect(isPrivateAddress(ip)).toBe(true)
	);

	it.each(["64:ff9b::a9fe:a9fe", "0:0:0:0:0:ffff:a9fe:a9fe", "fd00:ec2::254"])(
		"treats %s as cloud metadata",
		(ip) => expect(isCloudMetadataAddress(ip)).toBe(true)
	);

	it.each(["2001:4860:4860::8888", "64:ff9b::808:808", "::ffff:808:808"])("leaves public %s alone", (ip) => {
		expect(isPrivateAddress(ip)).toBe(false);
		expect(isCloudMetadataAddress(ip)).toBe(false);
	});

	it.each([
		"http://[64:ff9b::a9fe:a9fe]/latest/meta-data",
		"http://[0:0:0:0:0:ffff:7f00:1]:8123/",
		"http://[::ffff:0:a00:1]/",
		"http://[fd00:ec2::254]/",
	])("rejects %s", async (url) => {
		await expect(assertPublicUrl(url, { allowHttp: true })).rejects.toThrow();
	});
});

describe("IPv4 carried by 6to4 and Teredo (SHIELD)", () => {
	// Teredo stores the client address with every bit inverted:
	// 169.254.169.254 -> 5601:5601, 10.0.0.1 -> f5ff:fffe, 8.8.8.8 -> f7f7:f7f7.
	it.each([
		["2002:a9fe:a9fe::1", ["169.254.169.254"]],
		["2002:a00:1::", ["10.0.0.1"]],
		["2002:7f00:1:0:0:0:0:1", ["127.0.0.1"]],
		["2001:0:4136:e378:8000:63bf:5601:5601", ["169.254.169.254", "65.54.227.120"]],
		["2001::f5ff:fffe", ["10.0.0.1", "0.0.0.0"]],
		["2001:0:a00:1::f7f7:f7f7", ["8.8.8.8", "10.0.0.1"]],
	])("decodes %s", (input, expected) => {
		expect(embeddedIPv4Addresses(input)).toEqual(expected);
		expect(embeddedIPv4(input)).toBe(expected[0]);
	});

	it.each(["2002:a00:1::", "2001:0:4136:e378:8000:63bf:f5ff:fffe", "2001:0:a00:1::f7f7:f7f7"])(
		"treats %s as private",
		(ip) => expect(isPrivateAddress(ip)).toBe(true)
	);

	it.each(["2002:a9fe:a9fe::1", "2001:0:4136:e378:8000:63bf:5601:5601"])(
		"treats %s as cloud metadata, even with private networks allowed",
		async (ip) => {
			expect(isCloudMetadataAddress(ip)).toBe(true);
			await expect(
				assertPublicUrl(`http://[${ip}]/latest/meta-data`, { allowHttp: true, allowPrivateNetwork: true })
			).rejects.toThrow();
		}
	);

	it.each(["2002:808:808::1", "2001:0:4136:e378:8000:63bf:f7f7:f7f7", "2001:db8::1", "2001:4860:4860::8888"])(
		"leaves public %s alone",
		(ip) => {
			expect(isPrivateAddress(ip)).toBe(false);
			expect(isCloudMetadataAddress(ip)).toBe(false);
		}
	);

	it("rejects a hostname that resolves to a 6to4 address of a private host", async () => {
		await expect(
			assertPublicUrl("https://tunnel.example.com/", { lookup: async () => [{ address: "2002:c0a8:101::1" }] })
		).rejects.toThrow();
	});
});

describe("multicast and reserved ranges (SHIELD)", () => {
	it.each([
		"ff02::1",
		"ff05::fb",
		"FF0E::1",
		"192.0.0.1",
		"192.0.0.192",
		"198.18.0.1",
		"198.19.255.254",
		"224.0.0.251",
		"239.255.255.250",
		"240.0.0.1",
		"255.255.255.255",
	])("treats %s as private", (ip) => {
		expect(isPrivateAddress(ip)).toBe(true);
	});

	it.each(["192.0.1.1", "192.1.0.1", "198.17.255.255", "198.20.0.1", "223.255.255.255"])(
		"leaves %s alone",
		(ip) => {
			expect(isPrivateAddress(ip)).toBe(false);
		}
	);

	it("rejects multicast and reserved literals in a URL", async () => {
		for (const url of ["http://[ff02::1]/", "http://198.18.0.1/", "http://240.0.0.1/", "http://192.0.0.192/"]) {
			await expect(assertPublicUrl(url, { allowHttp: true })).rejects.toThrow();
		}
	});
});
