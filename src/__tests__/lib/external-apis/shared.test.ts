import { costLabel, fmtUsd } from "@/lib/external-apis/format";
import { hostCost, hostOfSpan, isExternalApiRange, isInternalHost, normalizeHost, parseHostPrice, perCall } from "@/lib/external-apis/shared";
import en from "@/constants/messages";

// SHIELD: external APIs — host names, internal hosts, prices and how a cost is labelled.

describe("host names", () => {
	it("normalizes what people and spans write", () => {
		expect(normalizeHost("API.Stripe.com")).toBe("api.stripe.com");
		expect(normalizeHost("https://api.stripe.com:443/v1/charges?x=1")).toBe("api.stripe.com");
		expect(normalizeHost("api.twilio.com.")).toBe("api.twilio.com");
		expect(normalizeHost("  10.1.2.3:8080 ")).toBe("10.1.2.3");
		for (const bad of ["", "   ", "user@evil.com", "a b.com", "-bad.com", "x".repeat(400), 42, null, undefined, "<script>"]) expect(normalizeHost(bad)).toBeNull();
	});

	it("reads the host from server.address, then net.peer.name, then the URL", () => {
		expect(hostOfSpan({ "server.address": "API.openai.com", "url.full": "https://other.example.com/x" })).toBe("api.openai.com");
		expect(hostOfSpan({ "net.peer.name": "api.sendgrid.com" })).toBe("api.sendgrid.com");
		expect(hostOfSpan({ "url.full": "https://hooks.slack.com:443/services/T1" })).toBe("hooks.slack.com");
		expect(hostOfSpan({ "http.url": "https://api.twilio.com/2010-04-01/Accounts" })).toBe("api.twilio.com");
		expect(hostOfSpan({})).toBe("");
	});

	it("tells internal hosts from third parties", () => {
		for (const h of ["localhost", "orders", "127.0.0.1", "10.0.3.4", "192.168.1.9", "172.16.0.1", "172.31.255.1", "169.254.169.254", "orders.shop.svc.cluster.local", "db.internal", "printer.local", "redis.svc"]) {
			expect([h, isInternalHost(h)]).toEqual([h, true]);
		}
		for (const h of ["api.stripe.com", "api.openai.com", "bedrock-runtime.us-east-1.amazonaws.com", "172.32.0.1", "8.8.8.8", "internal.example.com"]) {
			expect([h, isInternalHost(h)]).toEqual([h, false]);
		}
	});

	it("accepts the list's ranges only", () => {
		expect(["15m", "1h", "6h", "24h"].every(isExternalApiRange)).toBe(true);
		expect(isExternalApiRange("7d")).toBe(false);
		expect(isExternalApiRange("1h; DROP")).toBe(false);
	});
});

describe("prices", () => {
	it("parses a price and names the field that is wrong", () => {
		expect(parseHostPrice({ host: "https://API.stripe.com", price: 0.3, unit: "call" })).toEqual({ ok: true, value: { host: "api.stripe.com", price: 0.3, unit: "call", note: "" } });
		expect(parseHostPrice({ host: "api.twilio.com", price: 7.9, unit: "1k", note: " SMS " })).toMatchObject({ ok: true, value: { unit: "1k", note: "SMS" } });
		expect(parseHostPrice(null)).toEqual({ ok: false, field: "body" });
		expect(parseHostPrice([])).toEqual({ ok: false, field: "body" });
		expect(parseHostPrice({ host: "not a host", price: 1, unit: "call" })).toEqual({ ok: false, field: "host" });
		for (const price of [-1, "1", Number.NaN, Infinity, 2_000_000, undefined]) expect(parseHostPrice({ host: "a.com", price, unit: "call" })).toEqual({ ok: false, field: "price" });
		expect(parseHostPrice({ host: "a.com", price: 1, unit: "month" })).toEqual({ ok: false, field: "unit" });
		expect(parseHostPrice({ host: "a.com", price: 1, unit: "call", note: "x".repeat(201) })).toEqual({ ok: false, field: "note" });
	});

	it("prices one call per call or per 1,000 calls", () => {
		expect(perCall(0.5, "call")).toBe(0.5);
		expect(perCall(8, "1k")).toBe(0.008);
	});
});

describe("cost", () => {
	it("uses recorded model usage first, then the host's price, else none", () => {
		expect(hostCost({ usage: 12.5, vendor: "openai", calls: 100, price: { price: 1, unit: "call" } })).toEqual({ amount: 12.5, basis: "usage", estimated: true, vendor: "openai" });
		expect(hostCost({ usage: 0, calls: 2000, price: { price: 5, unit: "1k" } })).toEqual({ amount: 10, basis: "rate", estimated: true, price: 5, unit: "1k" });
		expect(hostCost({ usage: 0, calls: 10, price: null })).toBeNull();
	});

	it("labels every figure an estimate and says where it came from", () => {
		const usage = costLabel({ amount: 12.5, basis: "usage", estimated: true, vendor: "anthropic" });
		expect(usage).toEqual({ amount: "$12.50", label: en().EXTERNAL_API_COST_ESTIMATED, source: en().EXTERNAL_API_COST_USAGE, title: expect.stringContaining("anthropic") });
		expect(usage.title).toMatch(/not a bill/i);
		const rate = costLabel({ amount: 10, basis: "rate", estimated: true, price: 5, unit: "1k" });
		expect(rate).toMatchObject({ amount: "$10.00", label: "Estimated", source: en().EXTERNAL_API_COST_RATE });
		expect(rate.title).toContain("$5.00 per 1,000 calls");
	});

	it("shows small amounts to the tenth of a cent", () => {
		expect(fmtUsd(0.0042)).toBe("$0.0042");
		expect(fmtUsd(0)).toBe("$0.00");
		expect(fmtUsd(1234.5)).toBe("$1,234.50");
	});
});
