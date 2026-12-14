import { analyzeEmail, checkLink, combineWithAssist, deterministicVerdict, type AnalyzeDeps } from "@/lib/security/email-safety/analyze";
import { attachmentSignals, parseAuthenticationResults, senderSignals } from "@/lib/security/email-safety/content";
import type { EmailInput } from "@/lib/security/email-safety/types";

const ctx = { orgDomains: ["acme.com"], protectedDomains: [], approvedOauthAppIds: [], firstTimeSender: false };
const email = (over: Partial<EmailInput> = {}): EmailInput => ({ from: { name: "Jane", address: "jane@partner.example" }, replyTo: [], subject: "Hello", body: "See you Tuesday.", links: [], attachments: [], ...over });
const noRep: AnalyzeDeps = { reputation: async () => new Map() };

describe("email safety: sender and attachments", () => {
	it("reads Authentication-Results and flags a spoof of the organization's own domain", () => {
		expect(parseAuthenticationResults(["mx.acme.com; spf=fail smtp.mailfrom=evil.example; dkim=none; dmarc=fail header.from=acme.com"])?.dmarc).toBe("fail");
		const s = senderSignals(email({ from: { name: "CEO", address: "ceo@acme.com" }, authenticationResults: ["x; spf=fail; dkim=none; dmarc=fail"] }), { orgDomains: ["acme.com"], protectedDomains: [], firstTimeSender: false });
		expect(s.find((x) => x.code === "own_domain_spoof")?.severity).toBe("critical");
	});
	it("flags reply-to mismatches, display-name tricks and lookalike senders", () => {
		const s = senderSignals(email({ from: { name: "Microsoft 365 (security@microsoft.com)", address: "alerts@acrne.com" }, replyTo: ["x@gmail.com"] }), { orgDomains: ["acme.com"], protectedDomains: [], firstTimeSender: true });
		expect(s.map((x) => x.code)).toEqual(expect.arrayContaining(["display_name_address", "display_name_brand", "reply_to_mismatch", "sender_lookalike", "first_time_sender"]));
	});
	it("flags dangerous attachments", () => {
		const codes = attachmentSignals([{ name: "invoice.pdf.exe" }, { name: "scan.iso" }, { name: "pay.htm", flags: { htmlSmuggling: true } }, { name: "q3.xlsm" }, { name: "ann‮gpj.exe" }, { name: "photo.jpg" }]).map((s) => s.code);
		expect(codes).toEqual(["attachment_double_extension", "attachment_disk_image", "attachment_html_smuggling", "attachment_macro", "attachment_rtlo"]);
	});
});

describe("email safety: verdict", () => {
	it("is safe for an ordinary email", async () => {
		const a = await analyzeEmail(email(), ctx, noRep);
		expect(a.verdict).toBe("safe");
		expect(a.ai.status).toBe("off");
	});
	it("language alone does not make an email likely social engineering", async () => {
		const a = await analyzeEmail(email({ body: "Urgent: please act immediately. The CEO asked me." }), ctx, noRep);
		expect(a.verdict).not.toBe("likely_social_engineering");
	});
	it("a mismatched link to a new domain asking for a password headlines the link", async () => {
		const deps: AnalyzeDeps = {
			reputation: async () => new Map(),
			domainAge: async () => ({ ageDays: 3 }),
			expand: async () => ({ page: { finalHost: "secure-paypa1.top", hops: 1, title: "PayPal: Log in", formHosts: ["collect.evil.example"], asksPassword: true, iconHost: null, impersonates: "paypal" } }),
		};
		const a = await analyzeEmail(email({ links: [{ href: "https://secure-paypa1.top/x", text: "www.paypal.com" }] }), ctx, deps);
		expect(a.verdict).toBe("likely_social_engineering");
		expect(a.headline).toContain("paypal.com");
		expect(a.headline).toContain("secure-paypa1.top");
		expect(a.headline).toContain("password");
		expect(a.links[0].status).toBe("malicious");
	});
	it("threat intel on a link or an attachment hash is critical", async () => {
		const hash = "a".repeat(64);
		const deps: AnalyzeDeps = { reputation: async (values) => new Map(values.filter((v) => v === "bad.example" || v === hash).map((v) => [v, { source: "URLhaus", confidence: 90 }])) };
		const a = await analyzeEmail(email({ links: [{ href: "https://bad.example/p" }], attachments: [{ name: "doc.pdf", sha256: hash }] }), ctx, deps);
		expect(a.signals.filter((s) => s.code === "link_reputation" || s.code === "attachment_reputation")).toHaveLength(2);
		expect(a.verdict).toBe("likely_social_engineering");
	});
	it("the AI can raise one step on evidence, never lower and never act alone", () => {
		const ok = { status: "ok" as const, tactic: "bec" as const, confidence: 0.9, explanation: "", provider: "p", model: "m" };
		expect(combineWithAssist({ verdict: "safe", score: 20 }, ok)).toEqual({ verdict: "suspicious", raised: true });
		expect(combineWithAssist({ verdict: "suspicious", score: 30 }, ok)).toEqual({ verdict: "likely_social_engineering", raised: true });
		expect(combineWithAssist({ verdict: "safe", score: 0 }, ok).verdict).toBe("safe");
		expect(combineWithAssist({ verdict: "likely_social_engineering", score: 90 }, { ...ok, tactic: "none" }).verdict).toBe("likely_social_engineering");
		expect(combineWithAssist({ verdict: "suspicious", score: 30 }, { ...ok, confidence: 0.5 }).verdict).toBe("suspicious");
	});
	it("a failing assist leaves the deterministic verdict", async () => {
		const a = await analyzeEmail(email({ links: [{ href: "javascript:void(0)" }] }), ctx, { ...noRep, assist: async () => { throw new Error("boom"); } });
		expect(a.verdict).toBe("likely_social_engineering");
		expect(a.ai.status).toBe("unavailable");
	});
	it("scores from the findings", () => {
		expect(deterministicVerdict([]).verdict).toBe("safe");
	});
	it("checks a pasted link the same way", async () => {
		const r = await checkLink({ href: "https://acrne.com/login" }, ctx, noRep);
		expect(r?.link.status).toBe("suspicious");
		expect(r?.signals.map((s) => s.code)).toContain("link_lookalike");
	});
	it("an unexpanded shortener is unchecked, not safe", async () => {
		const r = await checkLink({ href: "https://bit.ly/abc" }, ctx, noRep);
		expect(r?.link.status).toBe("unchecked");
	});
});
