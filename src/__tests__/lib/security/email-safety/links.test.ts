import { analyzeLink, shownDomain, stripUrl } from "@/lib/security/email-safety/links";
import { lookalikeOf, registrableDomain, homoglyphSkeleton } from "@/lib/security/email-safety/domains";

const ctx = { orgDomains: ["acme.com"], protectedDomains: ["globex-supplies.com"], approvedOauthAppIds: ["11111111-2222-3333-4444-555555555555"] };
const codes = (href: string, text?: string) => analyzeLink({ href, text }, 0, ctx)?.signals.map((s) => s.code) ?? [];

describe("email safety: domains", () => {
	it("finds the registrable domain, including multi-part suffixes and shared hosting", () => {
		expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
		expect(registrableDomain("login.evil.github.io")).toBe("evil.github.io");
		expect(registrableDomain("WWW.Example.COM.")).toBe("example.com");
	});
	it("spots homoglyphs, typos, ASCII tricks and suffix swaps", () => {
		expect(homoglyphSkeleton("micrоsoft.com")).toBe("microsoft.com"); // Cyrillic o
		expect(lookalikeOf("xn--micrsoft-qbh.com", ["microsoft.com"])?.how).toBe("homoglyph");
		expect(lookalikeOf("rnicrosoft.com", ["microsoft.com"])?.how).toBe("confusable");
		expect(lookalikeOf("micros0ft.com", ["microsoft.com"])?.how).toBe("confusable");
		expect(lookalikeOf("acme.co", ["acme.com"])?.how).toBe("tld");
		expect(lookalikeOf("ibm.co", ["ibm.com"])).toBeNull(); // too short to judge
		expect(lookalikeOf("paypal.co", ["paypal.com"])?.how).toBe("tld");
		expect(lookalikeOf("globex-suplies.com", ["globex-supplies.com"])?.how).toBe("edit");
		expect(lookalikeOf("microsoft.com", ["microsoft.com"])).toBeNull();
	});
});

describe("email safety: link checks", () => {
	it("flags a link that shows one domain and goes to another", () => {
		expect(shownDomain("https://www.paypal.com/signin")).toBe("paypal.com");
		expect(codes("https://paypa1-secure.top/login", "www.paypal.com")).toEqual(expect.arrayContaining(["link_text_mismatch"]));
		expect(codes("https://www.paypal.com/x", "Click here")).not.toContain("link_text_mismatch");
	});
	it("flags script and file schemes, raw addresses and user-info tricks", () => {
		expect(codes("javascript:alert(1)")).toContain("link_script_scheme");
		expect(codes("file://attacker.example/share")).toContain("link_file_scheme");
		expect(codes("http://192.168.10.5/login")).toContain("link_raw_ip");
		expect(codes("http://3232235521/")).toContain("link_raw_ip");
		expect(codes("https://login.microsoft.com@evil.example/")).toContain("link_userinfo");
	});
	it("flags homoglyph and lookalike domains of the organization and brands", () => {
		expect(codes("https://xn--micrsoft-qbh.com/")).toContain("link_homoglyph");
		expect(codes("https://acrne.com/invoice")).toContain("link_lookalike");
		expect(codes("https://globex-suplies.com/pay")).toContain("link_lookalike");
		expect(codes("https://acme.com/portal")).toEqual([]);
		expect(codes("https://login.microsoftonline.com/common")).toEqual([]);
	});
	it("flags a brand named on a site it does not own", () => {
		expect(codes("https://microsoft-login.secure-auth.net/")).toContain("link_brand_in_subdomain");
	});
	it("unwraps safe-link wrappers without flagging them, and checks the target", () => {
		const wrapped = `https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent("https://acrne.com/pay?t=secret")}&data=x`;
		const parsed = analyzeLink({ href: wrapped }, 0, ctx)!;
		expect(parsed.domain).toBe("acrne.com");
		expect(parsed.stripped).toBe("https://acrne.com/pay");
		expect(parsed.signals.map((s) => s.code)).toContain("link_lookalike");
		expect(parsed.signals.map((s) => s.code)).not.toContain("link_open_redirect");
	});
	it("flags open redirects to another site", () => {
		expect(codes("https://news.example.org/out?url=https%3A%2F%2Fphish.example.net%2F")).toContain("link_open_redirect");
	});
	it("flags OAuth consent for an unknown app with broad scopes, not an approved one", () => {
		const base = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?response_type=code&scope=Mail.Read%20Files.ReadWrite.All%20offline_access&client_id=";
		const unknown = analyzeLink({ href: `${base}99999999-0000-0000-0000-000000000000` }, 0, ctx)!;
		expect(unknown.signals.find((s) => s.code === "oauth_consent_phish")?.severity).toBe("critical");
		expect(codes(`${base}11111111-2222-3333-4444-555555555555`)).not.toContain("oauth_consent_phish");
	});
	it("flags device-code sign-in pages", () => {
		expect(codes("https://microsoft.com/devicelogin")).toContain("device_code_lure");
	});
	it("never keeps the query or fragment in what lookups see", () => {
		const parsed = analyzeLink({ href: "https://bit.ly/abc?user=jane@acme.com#t" }, 0, ctx)!;
		expect(parsed.stripped).toBe("https://bit.ly/abc");
		expect(parsed.display).not.toContain("jane");
		expect(parsed.isShortener).toBe(true);
		expect(stripUrl(new URL("https://a.example/p?q=1#f"))).toBe("https://a.example/p");
	});
	it("ignores mailto and tel links", () => {
		expect(analyzeLink({ href: "mailto:a@b.com" }, 0, ctx)).toBeNull();
	});
});
