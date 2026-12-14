/**
 * @jest-environment node
 */
// SHIELD: cost per end customer — what of a customer id on telemetry is kept.
// User ids only ever as a keyed hash (dropped without a key); tenant ids as
// given unless the organisation hashes them; neither when the setting could
// not be read; the ingest step applies this to every attribute list of a
// decoded request and never throws on a malformed one.

import {
	CUSTOMER_TENANT_ATTRIBUTE,
	CUSTOMER_USER_ATTRIBUTE,
	customerIdHash,
	customerIdOf,
	minimiseCustomerIdentity,
	storedTenantId,
	storedUserId,
} from "@/lib/platform/end-customers/identity";
import { applyContentPolicy } from "@/lib/platform/retention/apply";
import { DEFAULT_DATA_RETENTION } from "@/lib/platform/retention/model";

const KEY = "k".repeat(64);

const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });
function request(attributes: { key: string; value: unknown }[], resource: { key: string; value: unknown }[] = []) {
	return {
		resourceSpans: [{ resource: { attributes: resource }, scopeSpans: [{ spans: [{ name: "chat", attributes, events: [{ name: "e", attributes: [...attributes] }] }] }] }],
	} as Record<string, unknown>;
}
const spanAttrs = (req: Record<string, unknown>) => (req as any).resourceSpans[0].scopeSpans[0].spans[0].attributes as { key: string; value: { stringValue: string } }[];
const valueOf = (attrs: { key: string; value: { stringValue: string } }[], key: string) => attrs.find((a) => a.key === key)?.value.stringValue;

describe("customer ids", () => {
	it("accepts 1–256 characters without control characters, numbers as text", () => {
		expect(customerIdOf(" acme ")).toBe("acme");
		expect(customerIdOf(42)).toBe("42");
		expect(customerIdOf("")).toBeNull();
		expect(customerIdOf("a".repeat(257))).toBeNull();
		expect(customerIdOf("ac\nme")).toBeNull();
		expect(customerIdOf({})).toBeNull();
	});

	it("hashes under the organisation's key, distinct for tenants and users, and never without a key", () => {
		const u = customerIdHash(KEY, "user", "u-1");
		expect(u).toMatch(/^uh_[0-9a-f]{32}$/);
		expect(customerIdHash(KEY, "tenant", "u-1")).toMatch(/^th_/);
		expect(customerIdHash(KEY, "tenant", "u-1").slice(3)).not.toBe(u.slice(3));
		expect(customerIdHash("other".repeat(10), "user", "u-1")).not.toBe(u);
		expect(customerIdHash("", "user", "u-1")).toBe("");
	});

	it("keeps tenant ids as given by default and hashes user ids", () => {
		expect(storedTenantId("acme", { hashTenants: false, hashKey: KEY })).toBe("acme");
		expect(storedUserId("alice@acme.com", { hashTenants: false, hashKey: KEY })).toBe(customerIdHash(KEY, "user", "alice@acme.com"));
	});

	it("drops a user id when there is no key, never keeping it raw", () => {
		expect(storedUserId("alice@acme.com", { hashTenants: false })).toBeNull();
	});

	it("hashes tenant ids when the organisation chose it, and drops them without a key", () => {
		expect(storedTenantId("acme", { hashTenants: true, hashKey: KEY })).toBe(customerIdHash(KEY, "tenant", "acme"));
		expect(storedTenantId("acme", { hashTenants: true })).toBeNull();
	});

	it("keeps neither id when the setting could not be read", () => {
		expect(storedTenantId("acme", { hashTenants: false, unknown: true })).toBeNull();
		expect(storedUserId("u", { hashTenants: false, unknown: true, hashKey: KEY })).toBeNull();
	});

	it("does not hash an id twice", () => {
		const once = customerIdHash(KEY, "user", "u-1");
		expect(storedUserId(once, { hashTenants: false, hashKey: KEY })).toBe(once);
	});
});

// The shared parity vector: the same key, ids and hashes are asserted in the
// collector's processor (src/otel-collector/processor/shield360enrichprocessor/
// customer_test.go), so the collector and the platform store the same id.
describe("parity with the bundled collector", () => {
	const PARITY_KEY = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
	it("hashes the shared vector to the same values", () => {
		expect(customerIdHash(PARITY_KEY, "user", "alice@acme.com")).toBe("uh_1371de4c8f3a96fabff0f407accbaaf0");
		expect(customerIdHash(PARITY_KEY, "tenant", "acme")).toBe("th_7190d7d261bf4ed546fd0baa3051e86c");
		expect(customerIdHash(PARITY_KEY, "user", "Zoë ✓")).toBe("uh_633786e4482ebe2f680219b52a037719");
	});

	it("validates ids the same way", () => {
		expect(customerIdOf(" acme\u00a0")).toBe("acme");
		expect(customerIdOf("\ufeffacme")).toBe("acme");
		expect(customerIdOf("\u0085acme")).toBeNull();
		expect(customerIdOf("😀".repeat(200))).toBeNull();
	});
});

describe("the ingest step", () => {
	it("rewrites span, event and resource attributes in place", () => {
		const req = request([attr(CUSTOMER_TENANT_ATTRIBUTE, "acme"), attr(CUSTOMER_USER_ATTRIBUTE, "alice"), attr("gen_ai.request.model", "gpt-4o")], [attr(CUSTOMER_USER_ATTRIBUTE, "bob")]);
		const changed = minimiseCustomerIdentity("traces", req, { hashTenants: false, hashKey: KEY });
		expect(changed).toBe(3);
		const attrs = spanAttrs(req);
		expect(valueOf(attrs, CUSTOMER_TENANT_ATTRIBUTE)).toBe("acme");
		expect(valueOf(attrs, CUSTOMER_USER_ATTRIBUTE)).toBe(customerIdHash(KEY, "user", "alice"));
		expect(valueOf(attrs, "gen_ai.request.model")).toBe("gpt-4o");
		const event = (req as any).resourceSpans[0].scopeSpans[0].spans[0].events[0].attributes;
		expect(valueOf(event, CUSTOMER_USER_ATTRIBUTE)).toBe(customerIdHash(KEY, "user", "alice"));
		const resource = (req as any).resourceSpans[0].resource.attributes;
		expect(valueOf(resource, CUSTOMER_USER_ATTRIBUTE)).toBe(customerIdHash(KEY, "user", "bob"));
		expect(JSON.stringify(req)).not.toContain("alice");
		expect(JSON.stringify(req)).not.toContain("bob");
	});

	it("removes invalid and unkeyed values instead of storing them", () => {
		const req = request([attr(CUSTOMER_TENANT_ATTRIBUTE, "a".repeat(300)), attr(CUSTOMER_USER_ATTRIBUTE, "alice")]);
		minimiseCustomerIdentity("traces", req, { hashTenants: false });
		expect(spanAttrs(req).map((a) => a.key)).toEqual([]);
	});

	it("applies to log records and leaves metrics alone", () => {
		const logs = { resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes: [attr(CUSTOMER_USER_ATTRIBUTE, "alice")] }] }] }] } as Record<string, unknown>;
		minimiseCustomerIdentity("logs", logs, { hashTenants: false, hashKey: KEY });
		expect(JSON.stringify(logs)).not.toContain("alice");
		expect(minimiseCustomerIdentity("metrics", {}, { hashTenants: false })).toBe(0);
	});

	it("never throws on a malformed request", () => {
		expect(() => minimiseCustomerIdentity("traces", { resourceSpans: [null, { scopeSpans: "x" }, { resource: 5 }] }, { hashTenants: false })).not.toThrow();
	});

	it("runs in applyContentPolicy, and a policy without a customer setting keeps neither id", () => {
		const keyed = request([attr(CUSTOMER_TENANT_ATTRIBUTE, "acme"), attr(CUSTOMER_USER_ATTRIBUTE, "alice")]);
		applyContentPolicy("traces", keyed, { tenantId: "t", organisationId: "o", settings: { ...DEFAULT_DATA_RETENTION }, contentCapture: "metadata" as never, customerIdentity: { hashTenants: false, hashKey: KEY } });
		expect(valueOf(spanAttrs(keyed), CUSTOMER_TENANT_ATTRIBUTE)).toBe("acme");
		expect(valueOf(spanAttrs(keyed), CUSTOMER_USER_ATTRIBUTE)).toMatch(/^uh_/);

		const fallback = request([attr(CUSTOMER_TENANT_ATTRIBUTE, "acme"), attr(CUSTOMER_USER_ATTRIBUTE, "alice")]);
		applyContentPolicy("traces", fallback, { tenantId: "t", organisationId: null, settings: { ...DEFAULT_DATA_RETENTION }, contentCapture: "metadata" as never, fallback: true });
		expect(spanAttrs(fallback).filter((a) => a.key.startsWith("shield360.customer."))).toEqual([]);
	});
});
