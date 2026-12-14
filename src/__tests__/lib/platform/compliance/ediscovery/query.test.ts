/**
 * @jest-environment node
 */
import { compileQuery, jsonSpellings, matchesQuery, parseQuery, QueryError, queryTerms } from "@/lib/platform/compliance/ediscovery/query";
import { parseCriteria } from "@/lib/platform/compliance/ediscovery/criteria";

const code = (text: string) => {
	try {
		parseQuery(text);
		return null;
	} catch (e) {
		return e instanceof QueryError ? e.code : "other";
	}
};

describe("eDiscovery keyword query", () => {
	it("reads words, phrases, AND, OR, NOT, a leading minus and brackets", () => {
		expect(parseQuery("")).toBeNull();
		expect(parseQuery("acme")).toEqual({ kind: "term", value: "acme", phrase: false });
		expect(parseQuery('acme "price list"')).toEqual({
			kind: "and",
			children: [
				{ kind: "term", value: "acme", phrase: false },
				{ kind: "term", value: "price list", phrase: true },
			],
		});
		expect(parseQuery("a OR b AND c")).toEqual({
			kind: "or",
			children: [
				{ kind: "term", value: "a", phrase: false },
				{ kind: "and", children: [{ kind: "term", value: "b", phrase: false }, { kind: "term", value: "c", phrase: false }] },
			],
		});
		expect(parseQuery("(a OR b) -draft")).toEqual({
			kind: "and",
			children: [
				{ kind: "or", children: [{ kind: "term", value: "a", phrase: false }, { kind: "term", value: "b", phrase: false }] },
				{ kind: "not", child: { kind: "term", value: "draft", phrase: false } },
			],
		});
		// A hyphen inside a word is part of the word.
		expect(parseQuery("e-mail")).toEqual({ kind: "term", value: "e-mail", phrase: false });
	});

	it("refuses what it cannot read", () => {
		expect(code('"open')).toBe("unbalanced");
		expect(code("(a OR b")).toBe("unbalanced");
		expect(code("a)")).toBe("unbalanced");
		expect(code("a AND")).toBe("dangling_operator");
		expect(code("OR a")).toBe("dangling_operator");
		expect(code('""')).toBe("empty_phrase");
		expect(code("x".repeat(1001))).toBe("too_long");
		expect(code(Array.from({ length: 33 }, (_, i) => `w${i}`).join(" "))).toBe("too_many_terms");
		expect(code("y".repeat(201))).toBe("term_too_long");
		expect(code("(".repeat(10) + "a" + ")".repeat(10))).toBe("too_deep");
	});

	it("compiles to SQL that names parameters and never carries what was typed", () => {
		const hostile = `x'); DROP TABLE shield360_legal_hold_records; --`;
		const tree = parseQuery(`"${hostile}" OR {q1:String} NOT acme`)!;
		const { sql, params } = compileQuery(tree, "record");
		expect(sql).not.toContain("DROP");
		expect(sql).not.toContain("acme");
		expect(sql).not.toContain("'");
		expect(sql).toMatch(/^\(positionCaseInsensitiveUTF8\(record, \{q0:String\}\) > 0 OR \(positionCaseInsensitiveUTF8\(record, \{q1:String\}\) > 0 AND NOT \(positionCaseInsensitiveUTF8\(record, \{q2:String\}\) > 0\)\)\)$/);
		expect(Object.values(params)).toEqual([hostile, "{q1:String}", "acme"]);
	});

	it("searches a term as it is written inside the preserved JSON", () => {
		expect(jsonSpellings('say "hi"')).toEqual(['say \\"hi\\"']);
		expect(jsonSpellings("https://x.test/a")).toEqual(["https://x.test/a", "https:\\/\\/x.test\\/a"]);
		const { sql, params } = compileQuery(parseQuery("a/b")!, "record");
		expect(sql).toContain(" OR ");
		expect(Object.keys(params)).toHaveLength(2);
	});

	it("matches the way ClickHouse will, and lists terms to highlight", () => {
		const tree = parseQuery('acme AND ("price list" OR contract) NOT draft');
		expect(matchesQuery(tree, '{"text":"ACME sent the Price List"}')).toBe(true);
		expect(matchesQuery(tree, '{"text":"acme contract draft"}')).toBe(false);
		expect(matchesQuery(tree, '{"text":"acme only"}')).toBe(false);
		expect(queryTerms(tree)).toEqual(["acme", "price list", "contract"]);
	});
});

describe("eDiscovery search criteria", () => {
	const sources = ["otel_traces", "shield360_guard_events"];

	it("refuses an empty search rather than return everything", () => {
		expect(parseCriteria({}, sources)[0]).toBe("empty");
		expect(parseCriteria({ query: "  " }, sources)[0]).toBe("empty");
	});

	it("checks every filter", () => {
		expect(parseCriteria({ query: "(a" }, sources)[0]).toBe("query_unbalanced");
		expect(parseCriteria({ query: "a", sources: ["users"] }, sources)[0]).toBe("bad_source");
		expect(parseCriteria({ query: "a", sensitiveTypes: ["dna"] }, sources)[0]).toBe("bad_sensitive_type");
		expect(parseCriteria({ query: "a", from: "nope" }, sources)[0]).toBe("bad_date");
		expect(parseCriteria({ query: "a", from: "2026-02-01", to: "2026-01-01" }, sources)[0]).toBe("bad_range");
		expect(parseCriteria({ query: "a", holdIds: ["../x"] }, sources)[0]).toBe("bad_hold");
		expect(parseCriteria({ query: "a", custodians: Array.from({ length: 101 }, (_, i) => ({ type: "person", name: `p${i}` })) }, sources)[0]).toBe(
			"too_many_custodians"
		);
	});

	it("keeps well-formed criteria, dropping malformed custodians and duplicates", () => {
		const [err, c] = parseCriteria(
			{
				custodians: [{ type: "person", name: " ana " }, { type: "person", name: "ana" }, { type: "robot", name: "x" }],
				sensitiveTypes: ["email", "email"],
				sources: ["otel_traces"],
				from: "2026-01-01T00:00:00Z",
			},
			sources
		);
		expect(err).toBeNull();
		expect(c).toMatchObject({ custodians: [{ type: "person", name: "ana" }], sensitiveTypes: ["email"], sources: ["otel_traces"], from: "2026-01-01T00:00:00.000Z", tree: null });
	});
});
