/**
 * @jest-environment node
 *
 * SHIELD: multi-step synthetics — the step runner: variables extracted from
 * one response reach the next request; assertions decide pass/fail; SSRF is
 * refused for private literals, for names that resolve private (on every
 * step and every redirect hop, so DNS rebinding between steps or hops is
 * caught), for redirects to private addresses and past the redirect cap; the
 * connection goes to the checked address; a cross-origin redirect drops the
 * step's headers; secrets never appear in a result; a filled-in header cannot
 * smuggle a line break.
 */
import { runSyntheticCheck, type StepRawResponse, type StepRequestFn } from "@/lib/uptime/multistep";
import { parseSteps, type SyntheticStep } from "@/lib/uptime/steps";

type Call = { url: string; method: string; headers: Record<string, string>; body: string | null; address: string };

const PUBLIC = "93.184.216.34";
const res = (status: number, body = "", headers: Record<string, string> = {}, location: string | null = null): StepRawResponse => ({ status, headers, body, location, certValidTo: null });

function harness(answers: ((call: Call) => StepRawResponse)[], lookup: (host: string) => string[] = () => [PUBLIC]) {
	const calls: Call[] = [];
	const lookups: string[] = [];
	const request: StepRequestFn = async (url, o) => {
		const call = { url: url.toString(), method: o.method, headers: o.headers, body: o.body, address: o.address };
		calls.push(call);
		const next = answers.shift();
		if (!next) throw new Error("unexpected request");
		return next(call);
	};
	const deps = { request, lookup: async (host: string) => (lookups.push(host), lookup(host).map((address) => ({ address }))) };
	return { calls, lookups, deps };
}

const steps = (raw: unknown[], secrets: string[] = []) => parseSteps(raw, new Set(secrets));

describe("multi-step runner", () => {
	it("extracts a JSON value and a header and uses them in the next step", async () => {
		const s = steps(
			[
				{ name: "Login", method: "POST", url: "https://api.example.com/login", headers: [{ name: "Authorization", value: "Bearer {{secret.TOKEN}}" }], body: '{"u":"a"}', extract: [{ name: "session", from: "json", path: "$.data.session" }, { name: "rid", from: "header", header: "x-request-id" }] },
				{ name: "Profile", url: "https://api.example.com/me?s={{session}}", headers: [{ name: "X-Rid", value: "{{rid}}" }], assert: [{ type: "json", path: "$.name", op: "equals", value: "Ada" }] },
			],
			["TOKEN"]
		);
		const h = harness([() => res(200, JSON.stringify({ data: { session: "a b/c" } }), { "x-request-id": "r-1" }), () => res(200, JSON.stringify({ name: "Ada" }))]);
		const out = await runSyntheticCheck(s, { TOKEN: "s3cr3t-value" }, h.deps);
		expect(out.ok).toBe(true);
		expect(h.calls[0].headers.Authorization).toBe("Bearer s3cr3t-value");
		expect(h.calls[0].body).toBe('{"u":"a"}');
		// URL values are encoded; headers carry them as they are.
		expect(h.calls[1].url).toBe("https://api.example.com/me?s=a%20b%2Fc");
		expect(h.calls[1].headers["X-Rid"]).toBe("r-1");
		expect(out.steps.map((x) => x.ok)).toEqual([true, true]);
	});

	it("extracts with an RE2 regex group", async () => {
		const s = steps([
			{ url: "https://a.example.com/form", extract: [{ name: "csrf", from: "regex", pattern: 'name="csrf" value="([^"]+)"' }] },
			{ url: "https://a.example.com/next", headers: [{ name: "X-CSRF", value: "{{csrf}}" }] },
		]);
		const h = harness([() => res(200, '<input name="csrf" value="tok123">'), () => res(204)]);
		const out = await runSyntheticCheck(s, {}, h.deps);
		expect(out.ok).toBe(true);
		expect(h.calls[1].headers["X-CSRF"]).toBe("tok123");
	});

	it("fails on a failed assertion, names it, and skips the steps after", async () => {
		const s = steps([
			{ name: "One", url: "https://a.example.com/1", assert: [{ type: "status", value: "200" }, { type: "latency", maxMs: 1000 }, { type: "header", name: "content-type", op: "contains", value: "json" }] },
			{ name: "Two", url: "https://a.example.com/2" },
		]);
		const h = harness([() => res(200, "{}", { "content-type": "text/html" })]);
		const out = await runSyntheticCheck(s, {}, h.deps);
		expect(out.ok).toBe(false);
		expect(out.error).toBe("assertion");
		expect(out.failedStep).toBe(0);
		expect(out.steps[0].failedAssertion).toEqual({ index: 2, type: "header" });
		expect(out.steps[1]).toMatchObject({ skipped: true, ok: false });
		expect(h.calls).toHaveLength(1);
	});

	it("expects 2xx when a step has no status assertion", async () => {
		const h = harness([() => res(500)]);
		const out = await runSyntheticCheck(steps([{ url: "https://a.example.com/" }]), {}, h.deps);
		expect(out).toMatchObject({ ok: false, error: "assertion", statusCode: 500 });
	});

	it("fails when a value to extract is missing", async () => {
		const s = steps([{ url: "https://a.example.com/", extract: [{ name: "id", from: "json", path: "$.id" }] }, { url: "https://a.example.com/{{id}}" }]);
		const h = harness([() => res(200, "{}")]);
		const out = await runSyntheticCheck(s, {}, h.deps);
		expect(out).toMatchObject({ ok: false, error: "extraction", failedStep: 0 });
	});

	it("refuses a private IP literal without sending anything", async () => {
		for (const url of ["http://127.0.0.1:8080/", "http://10.0.0.5/", "http://169.254.169.254/latest/meta-data/", "http://[::1]:8080/", "http://localhost:8080/"]) {
			const h = harness([]);
			const out = await runSyntheticCheck(steps([{ url }]), {}, h.deps);
			expect(out).toMatchObject({ ok: false, error: "blocked" });
			expect(h.calls).toHaveLength(0);
		}
	});

	it("refuses a name that resolves to a private address", async () => {
		const h = harness([], () => ["10.1.2.3"]);
		const out = await runSyntheticCheck(steps([{ url: "https://internal.example.com/" }]), {}, h.deps);
		expect(out).toMatchObject({ ok: false, error: "blocked" });
		expect(h.calls).toHaveLength(0);
	});

	it("catches DNS rebinding: the name is resolved again for each step and connects only to the checked address", async () => {
		let n = 0;
		const h = harness([() => res(200)], () => (n++ === 0 ? [PUBLIC] : ["169.254.169.254"]));
		const out = await runSyntheticCheck(steps([{ url: "https://rebind.example.com/a" }, { url: "https://rebind.example.com/b" }]), {}, h.deps);
		expect(h.calls).toHaveLength(1);
		expect(h.calls[0].address).toBe(PUBLIC);
		expect(out).toMatchObject({ ok: false, error: "blocked", failedStep: 1 });
	});

	it("checks every redirect hop and refuses one to a private address", async () => {
		const h = harness([() => res(302, "", {}, "http://192.168.1.1/admin")]);
		const out = await runSyntheticCheck(steps([{ url: "https://a.example.com/" }]), {}, h.deps);
		expect(out).toMatchObject({ ok: false, error: "blocked" });
		expect(h.calls).toHaveLength(1);
	});

	it("re-resolves the host on a redirect hop (rebinding on redirect)", async () => {
		let n = 0;
		const h = harness([() => res(301, "", {}, "/next")], () => (n++ === 0 ? [PUBLIC] : ["127.0.0.1"]));
		const out = await runSyntheticCheck(steps([{ url: "https://a.example.com/" }]), {}, h.deps);
		expect(out).toMatchObject({ ok: false, error: "blocked" });
		expect(h.lookups).toEqual(["a.example.com", "a.example.com"]);
	});

	it("stops after five redirects", async () => {
		const loop = () => res(302, "", {}, "https://a.example.com/again");
		const h = harness([loop, loop, loop, loop, loop, loop, loop]);
		const out = await runSyntheticCheck(steps([{ url: "https://a.example.com/" }]), {}, h.deps);
		expect(out).toMatchObject({ ok: false, error: "redirects" });
		expect(h.calls).toHaveLength(6);
	});

	it("drops the step's headers on a redirect to another origin and turns a POST into a GET on 303", async () => {
		const h = harness([() => res(303, "", {}, "https://other.example.net/landing"), () => res(200)]);
		const s = steps([{ method: "POST", url: "https://a.example.com/", headers: [{ name: "Authorization", value: "Bearer {{secret.K}}" }], body: "x=1" }], ["K"]);
		const out = await runSyntheticCheck(s, { K: "topsecret" }, h.deps);
		expect(out.ok).toBe(true);
		expect(h.calls[1]).toMatchObject({ url: "https://other.example.net/landing", method: "GET", body: null });
		expect(h.calls[1].headers).toEqual({});
	});

	it("keeps headers on a same-origin redirect", async () => {
		const h = harness([() => res(307, "", {}, "/v2"), () => res(200)]);
		const out = await runSyntheticCheck(steps([{ url: "https://a.example.com/v1", headers: [{ name: "X-Key", value: "k" }] }]), {}, h.deps);
		expect(out.ok).toBe(true);
		expect(h.calls[1].headers).toEqual({ "X-Key": "k" });
	});

	it("does not follow redirects when the step says not to", async () => {
		const h = harness([() => res(302, "", {}, "https://a.example.com/b")]);
		const out = await runSyntheticCheck(steps([{ url: "https://a.example.com/", followRedirects: false, assert: [{ type: "status", value: "302" }] }]), {}, h.deps);
		expect(out.ok).toBe(true);
		expect(h.calls).toHaveLength(1);
	});

	it("refuses a filled-in header value with a line break (no header injection)", async () => {
		const s = steps([{ url: "https://a.example.com/", extract: [{ name: "v", from: "json", path: "$.v" }] }, { url: "https://a.example.com/2", headers: [{ name: "X-V", value: "{{v}}" }] }]);
		const h = harness([() => res(200, JSON.stringify({ v: "a\r\nX-Evil: 1" }))]);
		const out = await runSyntheticCheck(s, {}, h.deps);
		expect(out).toMatchObject({ ok: false, error: "variable", failedStep: 1 });
		expect(h.calls).toHaveLength(1);
	});

	it("refuses a URL a variable turned private", async () => {
		const s = steps([{ url: "https://a.example.com/", extract: [{ name: "next", from: "json", path: "$.next" }] }, { url: "{{next}}" }]);
		const h = harness([() => res(200, JSON.stringify({ next: "http://169.254.169.254/latest" }))]);
		const out = await runSyntheticCheck(s, {}, h.deps);
		expect(out).toMatchObject({ ok: false, error: "blocked", failedStep: 1 });
		expect(h.calls).toHaveLength(1);
	});

	it("never puts a secret or a response value in its result", async () => {
		const s: SyntheticStep[] = steps([{ name: "Uses SECRETVALUE123", url: "https://a.example.com/", headers: [{ name: "Authorization", value: "{{secret.K}}" }], extract: [{ name: "t", from: "json", path: "$.t" }] }], ["K"]);
		const h = harness([() => res(200, JSON.stringify({ t: "RESPONSEVALUE" }))]);
		const out = await runSyntheticCheck(s, { K: "SECRETVALUE123" }, h.deps);
		const text = JSON.stringify(out);
		expect(text).not.toContain("SECRETVALUE123");
		expect(text).not.toContain("RESPONSEVALUE");
		expect(out.steps[0].name).toContain("[redacted]");
	});

	it("times out a step against its own timeout", async () => {
		let t = 0;
		const request: StepRequestFn = async () => {
			t += 20_000;
			throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
		};
		const out = await runSyntheticCheck(steps([{ url: "https://a.example.com/", timeoutSeconds: 5 }]), {}, { request, lookup: async () => [{ address: PUBLIC }], now: () => t });
		expect(out).toMatchObject({ ok: false, error: "timeout" });
	});
});
