/**
 * @jest-environment node
 *
 * Log template normalisation (variable parts become placeholders, secrets and
 * personal data never survive) and change correlation (the nearest earlier
 * change, the same app preferred, another app's change never blamed).
 */
import { BODY_SCAN_CHARS, TEMPLATE_MAX_CHARS, groupTemplates, normalizeLogTemplate, templateHash } from "@/lib/behavior/templates";
import { CORRELATION_WINDOW_MS, correlateChange, deploysFrom, type ChangeEvent } from "@/lib/behavior/correlate";

describe("log templates", () => {
	it("turns records that differ only in values into one template", () => {
		const a = normalizeLogTemplate("Payment 4411 failed for order 7f3c2a1b-1d2e-4f5a-8b9c-0d1e2f3a4b5c after 3021ms");
		const b = normalizeLogTemplate("Payment 87 failed for order 11111111-2222-4333-8444-555555555555 after 12ms");
		expect(a).toBe(b);
		expect(a).toBe("Payment <num> failed for order <id> after <num>ms");
	});

	it("replaces addresses, URLs, quoted values, paths, times and hex", () => {
		const t = normalizeLogTemplate(`GET https://api.example.com/v1/users?id=9 from 10.0.0.12:443 at 2026-10-30T10:01:02Z file /var/app/data/x.json user "bob" hash deadbeefcafe1234`);
		expect(t).not.toMatch(/example\.com|10\.0\.0\.12|bob|deadbeef|\/var\/app|2026-10-30/);
		expect(t).toContain("<url>");
		expect(t).toContain("<ip>");
		expect(t).toContain("<time>");
		expect(t).toContain("<path>");
		expect(t).toContain("<str>");
	});

	it("never keeps an email address, a card number or a secret-looking token", () => {
		const t = normalizeLogTemplate("login failed for ana.lima@acme.test card 4111 1111 1111 1111 token sk-live-abcdefghijklmnopqrstuvwxyz123456");
		expect(t).not.toMatch(/ana\.lima|acme|4111|abcdefghijklmnop/);
	});

	it("never keeps a cookie, an authorization header or the value of a secret-named key", () => {
		const cases = [
			"request failed Cookie: sessionid=abcdefghijklmnop; theme=dark",
			"Set-Cookie: sid=qwertyuiop; Path=/",
			"upstream said 401 for Authorization: Basic dXNlcjpw",
			"retry with authorization=Bearer abcdef",
			"login failed password=hunter user=bob",
			"config loaded api_key: zzzzzzzzzz session_token='abc'",
		];
		for (const body of cases) {
			const t = normalizeLogTemplate(body);
			expect(t).not.toMatch(/sessionid=|abcdefghijklmnop|qwertyuiop|dXNlcjpw|abcdef\b|hunter|zzzzzzzzzz|'abc'/);
			expect(t).toMatch(/<secret>|\[[a-z_]+\]/);
		}
	});

	it("collapses runs of one placeholder, clips long bodies and ignores empty ones", () => {
		expect(normalizeLogTemplate("values 1 2 3 4 5 end")).toBe("values <num> end");
		expect(normalizeLogTemplate("x ".repeat(BODY_SCAN_CHARS)).length).toBeLessThanOrEqual(TEMPLATE_MAX_CHARS);
		expect(normalizeLogTemplate("")).toBe("");
	});

	it("groups samples per app, counts them and hashes per app", () => {
		const groups = groupTemplates([
			{ entity: "checkout", body: "timeout after 30s calling 10.1.1.1" },
			{ entity: "checkout", body: "timeout after 31s calling 10.1.1.2" },
			{ entity: "search", body: "timeout after 30s calling 10.1.1.1" },
		]);
		expect(groups).toHaveLength(2);
		const checkout = groups.find((g) => g.entity === "checkout")!;
		expect(checkout.count).toBe(2);
		expect(checkout.hash).not.toBe(groups.find((g) => g.entity === "search")!.hash);
		expect(templateHash("checkout", checkout.template)).toBe(checkout.hash);
	});
});

describe("change correlation", () => {
	const START = Date.UTC(2026, 9, 30, 12, 0, 0);
	const min = (n: number) => START - n * 60_000;
	const changes: ChangeEvent[] = [
		{ kind: "flag", label: "checkout-v2 enabled", at: min(3), entity: "checkout" },
		{ kind: "config", label: "rasp.settings.update", at: min(1), entity: null },
		{ kind: "flag", label: "search-boost enabled", at: min(1), entity: "search" },
		{ kind: "deploy", label: "1.4.2", at: min(90), entity: "checkout" },
	];

	it("prefers the same app's change over a nearer change for every app", () => {
		expect(correlateChange(START, "checkout", changes)).toEqual({
			kind: "flag",
			label: "checkout-v2 enabled",
			at: new Date(min(3)).toISOString(),
			minutesBefore: 3,
			sameEntity: true,
		});
	});

	it("never blames another app's change, and falls back to an every-app change", () => {
		const found = correlateChange(START, "billing", changes);
		expect(found).toMatchObject({ kind: "config", label: "rasp.settings.update", sameEntity: false, minutesBefore: 1 });
	});

	it("ignores changes outside the window, and tolerates small clock skew", () => {
		expect(correlateChange(START, "checkout", [{ kind: "deploy", label: "old", at: START - CORRELATION_WINDOW_MS - 1, entity: "checkout" }])).toBeNull();
		expect(correlateChange(START, "checkout", [{ kind: "deploy", label: "late", at: START + 60_000, entity: "checkout" }])).toMatchObject({ minutesBefore: 0 });
		expect(correlateChange(START, "checkout", [{ kind: "deploy", label: "much later", at: START + 10 * 60_000, entity: "checkout" }])).toBeNull();
		expect(correlateChange(START, "checkout", [])).toBeNull();
	});

	it("reads deploys from releases: a release first seen after another one", () => {
		const since = min(60);
		const deploys = deploysFrom(
			[
				{ entity: "checkout", release: "1.4.1", firstAt: min(600) },
				{ entity: "checkout", release: "1.4.2", firstAt: min(10) },
				// An app's first release ever is not a deploy we can blame.
				{ entity: "search", release: "2.0.0", firstAt: min(10) },
				{ entity: "billing", release: "", firstAt: min(5) },
			],
			since
		);
		expect(deploys).toEqual([{ kind: "deploy", label: "1.4.2", at: min(10), entity: "checkout" }]);
	});
});
