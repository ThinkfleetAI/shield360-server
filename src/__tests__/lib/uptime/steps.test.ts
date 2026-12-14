/**
 * SHIELD: multi-step synthetics — what a multi-step check may hold: the
 * shape and limits of steps, extractions, assertions and secrets; secrets
 * only in headers and bodies; variables only after the step that extracts
 * them; the editor's line formats round-trip.
 */
import { StepInputError, applySecretsPatch, extractValues, firstFailedAssertion, parseJsonPath, parseSecretsPatch, parseSteps, readJsonPath } from "@/lib/uptime/steps";
import { assertionsFromText, assertionsToText, extractionsFromText, extractionsToText, headersFromText } from "@/lib/uptime/step-lines";
import { parseMonitorInput } from "@/lib/uptime/monitor";

const code = (fn: () => unknown) => {
	try {
		fn();
	} catch (err) {
		return err instanceof StepInputError ? `${err.code}@${err.step ?? "-"}` : "other";
	}
	return null;
};

describe("parseSteps", () => {
	const none = new Set<string>();
	it("accepts a valid check and fills defaults", () => {
		const [s] = parseSteps([{ url: "https://a.example.com/" }], none);
		expect(s).toMatchObject({ name: "Step 1", method: "GET", headers: [], body: null, timeoutSeconds: 10, followRedirects: true, extract: [], assert: [] });
	});
	it("refuses empty, too many and bad steps", () => {
		expect(code(() => parseSteps([], none))).toBe("steps_empty@-");
		expect(code(() => parseSteps(Array.from({ length: 11 }, () => ({ url: "https://a.example.com/" })), none))).toBe("steps_too_many@-");
		expect(code(() => parseSteps([{ url: "ftp://a.example.com/" }], none))).toBe("url@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", method: "TRACE" }], none))).toBe("method@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", body: "x" }], none))).toBe("body_method@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", timeoutSeconds: 31 }], none))).toBe("timeout@0");
		expect(code(() => parseSteps(Array.from({ length: 5 }, () => ({ url: "https://a.example.com/", timeoutSeconds: 30 })), none))).toBe("total_timeout@4");
	});
	it("refuses headers the runner owns and header values with line breaks", () => {
		expect(code(() => parseSteps([{ url: "https://a.example.com/", headers: [{ name: "Host", value: "evil" }] }], none))).toBe("header_forbidden@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", headers: [{ name: "X-A", value: "a\nb" }] }], none))).toBe("header_value@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", headers: [{ name: "Bad Name", value: "a" }] }], none))).toBe("header_name@0");
	});
	it("allows a secret only in headers and bodies, and only one the check holds", () => {
		const secrets = new Set(["TOKEN"]);
		expect(code(() => parseSteps([{ url: "https://a.example.com/", headers: [{ name: "Authorization", value: "Bearer {{secret.TOKEN}}" }] }], secrets))).toBeNull();
		expect(code(() => parseSteps([{ url: "https://a.example.com/?k={{secret.TOKEN}}" }], secrets))).toBe("secret_in_url@0");
		expect(code(() => parseSteps([{ method: "POST", url: "https://a.example.com/", body: "{{secret.OTHER}}" }], secrets))).toBe("secret_unknown@0");
	});
	it("allows a variable only after the step that extracts it", () => {
		expect(code(() => parseSteps([{ url: "https://a.example.com/{{id}}", extract: [{ name: "id", from: "json", path: "$.id" }] }], none))).toBe("variable_unknown@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", extract: [{ name: "id", from: "json", path: "$.id" }] }, { url: "https://a.example.com/{{id}}" }], none))).toBeNull();
		expect(code(() => parseSteps([{ url: "https://a.example.com/", extract: [{ name: "secretX", from: "json", path: "$.id" }] }], none))).toBe("variable_name@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", extract: [{ name: "a", from: "json", path: "$.a" }, { name: "a", from: "json", path: "$.b" }] }], none))).toBe("variable_duplicate@0");
	});
	it("checks JSON paths, regexes and assertions", () => {
		expect(code(() => parseSteps([{ url: "https://a.example.com/", extract: [{ name: "a", from: "json", path: "data.a" }] }], none))).toBe("json_path@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", extract: [{ name: "a", from: "regex", pattern: "(" }] }], none))).toBe("regex@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", extract: [{ name: "a", from: "regex", pattern: "a(b)", group: 2 }] }], none))).toBe("regex_group@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", assert: [{ type: "latency", maxMs: 0 }] }], none))).toBe("assert_latency@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", assert: [{ type: "status", value: "2xx" }] }], none))).toBe("assert_status@0");
		expect(code(() => parseSteps([{ url: "https://a.example.com/", assert: [{ type: "json", path: "$.a", op: "matches", value: "x" }] }], none))).toBe("assert_op@0");
	});
});

describe("JSON paths, extraction and assertions", () => {
	it("reads paths with indexes and quoted keys, own properties only", () => {
		expect(parseJsonPath('$.a[0]["b c"].d')).toEqual(["a", 0, "b c", "d"]);
		expect(readJsonPath({ a: [{ "b c": { d: 5 } }] }, ["a", 0, "b c", "d"])).toBe(5);
		expect(readJsonPath({}, ["constructor"])).toBeUndefined();
		expect(readJsonPath({}, ["__proto__"])).toBeUndefined();
		expect(parseJsonPath("$" + ".a".repeat(17))).toBeNull();
	});
	it("cuts extracted values to the limit", () => {
		const out = extractValues([{ name: "v", from: "json", path: "$.v" }], { status: 200, headers: {}, body: JSON.stringify({ v: "x".repeat(5000) }), responseMs: 1 });
		expect(out.v).toHaveLength(1000);
	});
	it("compares JSON values as text", () => {
		const r = { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ ok: true, n: 3, list: ["a", "b"] }), responseMs: 120 };
		expect(firstFailedAssertion([{ type: "json", path: "$.ok", op: "equals", value: "true" }, { type: "json", path: "$.n", op: "not_equals", value: "4" }, { type: "json", path: "$.list", op: "contains", value: '"b"' }, { type: "json", path: "$.list[1]", op: "exists", value: "" }], r)).toBe(-1);
		expect(firstFailedAssertion([{ type: "latency", maxMs: 100 }], r)).toBe(0);
		expect(firstFailedAssertion([{ type: "body", op: "not_contains", value: "ok" }], r)).toBe(0);
	});
});

describe("secrets", () => {
	it("patches by name, removes with null and caps the count", () => {
		expect(applySecretsPatch({ A: "1", B: "2" }, parseSecretsPatch({ A: null, C: "3" }))).toEqual({ B: "2", C: "3" });
		expect(code(() => parseSecretsPatch({ lower: "x" }))).toBe("secret_name@-");
		expect(code(() => parseSecretsPatch({ A: "" }))).toBe("secret_value@-");
		const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`S${i}`, "v"]));
		expect(code(() => applySecretsPatch({}, parseSecretsPatch(many)))).toBe("secrets_too_many@-");
	});
});

describe("the monitor body", () => {
	it("takes a multi-step monitor's URL and budget from its steps", () => {
		const [err, input] = parseMonitorInput({ name: "API", kind: "multistep", steps: [{ url: "https://a.example.com/login", timeoutSeconds: 5 }, { url: "https://a.example.com/me", timeoutSeconds: 7 }], intervalMinutes: 5 });
		expect(err).toBeNull();
		expect(input).toMatchObject({ kind: "multistep", url: "https://a.example.com/login", timeoutSeconds: 12, keyword: null });
		expect(input?.steps).toHaveLength(2);
	});
	it("refuses a first step to a private address", () => {
		const [err] = parseMonitorInput({ name: "API", kind: "multistep", steps: [{ url: "http://10.0.0.1/" }] });
		expect(err).toBeTruthy();
	});
	it("reports which step is wrong", () => {
		const [err] = parseMonitorInput({ name: "API", kind: "multistep", steps: [{ url: "https://a.example.com/" }, { url: "https://a.example.com/", method: "NOPE" }] });
		expect(err).toMatch(/^Step 2:/);
	});
});

describe("the editor's lines", () => {
	it("round-trips extractions and assertions", () => {
		const ex = extractionsFromText("token = json $.data.token\nrid = header X-Request-Id\ncsrf = regex value=\"([^\"]+)\"");
		expect(ex.bad).toBeNull();
		expect(extractionsFromText(extractionsToText(ex.items)).items).toEqual(ex.items);
		const as = assertionsFromText("status 200-299\nlatency < 500\njson $.ok == true\njson $.id exists\nheader content-type contains json\nbody not contains Error");
		expect(as.bad).toBeNull();
		expect(assertionsFromText(assertionsToText(as.items)).items).toEqual(as.items);
		expect(assertionsFromText("nonsense here").bad).toBe("nonsense here");
		expect(headersFromText("Accept: application/json\nX-Empty:").items).toEqual([{ name: "Accept", value: "application/json" }, { name: "X-Empty", value: "" }]);
	});
});
