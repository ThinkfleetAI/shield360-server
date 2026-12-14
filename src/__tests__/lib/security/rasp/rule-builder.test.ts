import { compileRuleExpr, evaluateRuleExpr } from "@/lib/security/rasp/rule-expr";
import { RULE_TEMPLATES, buildRuleExpression, conditionsFromLink, parseRuleExpression, type RuleCondition } from "@/lib/security/rasp/rule-builder";

const matches = (conditions: RuleCondition[], subject: object) => {
	const compiled = compileRuleExpr(buildRuleExpression(conditions));
	if (!compiled.ok) throw new Error(JSON.stringify(compiled.error));
	return evaluateRuleExpr(compiled.expr, subject).matched;
};

describe("rule builder", () => {
	it("writes an expression the platform and SDKs accept, for every field and operator", () => {
		const all: RuleCondition[] = [
			{ field: "path", op: "starts_with", value: "/admin" },
			{ field: "path", op: "not_starts_with", value: "/public" },
			{ field: "path", op: "is", value: "/login" },
			{ field: "path", op: "contains", value: "export" },
			{ field: "route", op: "is", value: "/users/:id" },
			{ field: "method", op: "one_of", value: "get, POST" },
			{ field: "ip", op: "in", value: "203.0.113.7" },
			{ field: "ip", op: "not_in", value: "10.0.0.0/8" },
			{ field: "header", op: "contains", key: "User-Agent", value: "sqlmap" },
			{ field: "query", op: "is", key: "id", value: "1" },
		];
		for (const c of all) expect(compileRuleExpr(buildRuleExpression([c])).ok).toBe(true);
	});

	it("matches as the sentence reads", () => {
		const rule: RuleCondition[] = [
			{ field: "path", op: "starts_with", value: "/admin" },
			{ field: "ip", op: "not_in", value: "10.0.0.0/8" },
		];
		expect(matches(rule, { request: { path: "/admin/users", ip: "203.0.113.7" } })).toBe(true);
		expect(matches(rule, { request: { path: "/admin/users", ip: "10.1.2.3" } })).toBe(false);
		expect(matches(rule, { request: { path: "/home", ip: "203.0.113.7" } })).toBe(false);
	});

	it("treats a single address as its own range and a header name in lower case", () => {
		expect(buildRuleExpression([{ field: "ip", op: "in", value: "203.0.113.7" }])).toBe('request.ip.inCidr("203.0.113.7/32")');
		expect(buildRuleExpression([{ field: "ip", op: "in", value: "2001:db8::1" }])).toBe('request.ip.inCidr("2001:db8::1/128")');
		expect(matches([{ field: "header", op: "contains", key: "User-Agent", value: "sqlmap" }], { request: { headers: { "user-agent": "sqlmap/1.8" } } })).toBe(true);
	});

	it("keeps quotes and backslashes inside the value", () => {
		const value = 'a"b\\c';
		const expression = buildRuleExpression([{ field: "path", op: "contains", value }]);
		expect(compileRuleExpr(expression).ok).toBe(true);
		expect(parseRuleExpression(expression)).toEqual([{ field: "path", op: "contains", value }]);
	});

	it("ignores conditions that are not finished", () => {
		expect(buildRuleExpression([{ field: "path", op: "is", value: "  " }])).toBe("");
		expect(buildRuleExpression([{ field: "header", op: "is", key: "", value: "x" }])).toBe("");
	});

	it("opens a rule it can rebuild exactly, and leaves the rest to the expression editor", () => {
		for (const expression of ['request.path.startsWith("/admin") && !request.ip.inCidr("10.0.0.0/8")', 'request.method in ["GET", "POST"]', 'request.headers["user-agent"].contains("x") && attack.type == "sql_injection"']) {
			const parsed = parseRuleExpression(expression);
			expect(parsed).not.toBeNull();
			expect(buildRuleExpression(parsed!)).toBe(expression);
		}
		expect(parseRuleExpression("")).toEqual([]);
		for (const expression of ['request.path == "/a" || request.path == "/b"', '(request.path == "/a")', 'request.path.matches("^/a")', 'request.path.lowerAscii() == "/a"', 'request.path == "/a"&&request.path == "/b"', 'request.path == "']) {
			expect(parseRuleExpression(expression)).toBeNull();
		}
	});

	it("has templates that compile once their blanks are filled", () => {
		for (const t of RULE_TEMPLATES) {
			const filled = t.conditions.map((c) => ({ ...c, value: c.value || "203.0.113.0/24" }));
			expect(compileRuleExpr(buildRuleExpression(filled)).ok).toBe(true);
		}
	});

	it("starts a rule from a link, ignoring what is not valid", () => {
		expect(conditionsFromLink({ route: "/users/:id", attack: "sql_injection" })).toEqual([
			{ field: "route", op: "is", value: "/users/:id" },
			{ field: "attack", op: "is", value: "sql_injection" },
		]);
		expect(conditionsFromLink({ attack: "not_an_attack" })).toEqual([]);
		expect(conditionsFromLink({})).toEqual([]);
		expect(conditionsFromLink({ route: "x".repeat(257) })).toEqual([]);
	});
});
