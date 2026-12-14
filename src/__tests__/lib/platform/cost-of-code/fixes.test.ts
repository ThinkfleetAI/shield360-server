import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import * as m from "@/constants/messages/en";
import { baseRule, fixFor, ticketOf } from "@/lib/platform/cost-of-code/fixes";
import type { CostPattern } from "@/lib/platform/cost-of-code/patterns";

const RULES_DIR = join(__dirname, "../../../../../../../cli/internal/codescan/rules");

function costRuleIds(): string[] {
	const ids: string[] = [];
	for (const file of readdirSync(RULES_DIR).filter((f) => f.endsWith("-cost.yaml"))) {
		for (const match of readFileSync(join(RULES_DIR, file), "utf8").matchAll(/^\s*- id: ((?:py\.)?cost\.[a-z0-9.-]+)\s*$/gm)) ids.push(match[1]);
	}
	return ids;
}

const finding = (over: Partial<CostPattern> = {}): CostPattern => ({
	fingerprint: "a".repeat(32),
	app: "shop",
	ruleId: "cost.db-query-in-loop",
	title: "Database query inside a loop (N+1)",
	severity: "MEDIUM",
	file: "src/orders/list.ts",
	line: 42,
	target: "github.com/acme/shop",
	commit: "0123456789abcdef",
	scannedAt: "2026-11-06T00:00:00.000Z",
	runtime: null,
	...over,
});

describe("how to fix a costly code pattern", () => {
	it("has guidance for every cost rule the CLI ships", () => {
		const ids = costRuleIds();
		expect(ids.length).toBeGreaterThanOrEqual(15);
		const missing = ids.filter((id) => !fixFor({ ruleId: id, file: id.startsWith("py.") ? "a.py" : "a.ts" }));
		expect(missing).toEqual([]);
	});

	it("shows the example in the finding's language, else the one the rule has", () => {
		expect(baseRule("py.cost.select-star")).toBe("select-star");
		expect(fixFor(finding({ ruleId: "py.cost.select-star", file: "app/db.py" }))).toMatchObject({ language: "python", before: m.COST_FIX_SELECT_STAR_BEFORE_PY });
		expect(fixFor(finding({ ruleId: "cost.select-star" }))).toMatchObject({ language: "javascript", after: m.COST_FIX_SELECT_STAR_AFTER_JS });
		// OFFSET pagination has only a JavaScript example.
		expect(fixFor(finding({ ruleId: "cost.offset-pagination", file: "jobs/page.py" }))).toMatchObject({ language: "javascript" });
		expect(fixFor(finding({ ruleId: "cost.not-a-rule" }))).toBeNull();
	});

	it("writes the finding as a ticket: where, what it cost, why, what to do, and the link", () => {
		const t = ticketOf(finding({ runtime: { app: "shop", line: 42, calls: 3200000, seconds: 640, aiCost: 0, computeCost: 142.5, cost: 142.5, monthly: 619.24 } }), "https://app.example.com/costs?tab=code");
		expect(t.title).toBe(m.COST_FIX_TICKET_TITLE("Database query inside a loop (N+1)", "src/orders/list.ts:42"));
		expect(t.body).toContain(m.COST_FIX_TICKET_FOUND("shop", "github.com/acme/shop", "0123456789ab"));
		expect(t.body).toContain(m.COST_FIX_TICKET_RUNTIME("3,200,000", "$143", "$619"));
		expect(t.body).toContain(m.COST_FIX_DB_QUERY_IN_LOOP_HOW);
		expect(t.body).toContain("```ts\n" + m.COST_FIX_DB_QUERY_IN_LOOP_AFTER_JS + "\n```");
		expect(t.body).toContain(m.COST_FIX_TICKET_LINK("https://app.example.com/costs?tab=code"));
	});

	it("still makes a ticket for a rule with no guidance and a finding never seen running", () => {
		const t = ticketOf(finding({ ruleId: "cost.future-rule", commit: null }), null);
		expect(t.body).toContain(m.COST_FIX_TICKET_NOT_SEEN);
		expect(t.body).not.toContain(m.COST_FIX_WHY);
	});
});
