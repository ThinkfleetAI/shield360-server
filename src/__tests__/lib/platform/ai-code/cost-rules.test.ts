import { COST_RULES, findCostPatterns, isRuleTarget } from "@/lib/platform/ai-code/cost-rules";
import { parsePatch } from "@/lib/platform/ai-code/patch";

function added(lines: string[], before: string[] = []): string {
	const body = [...before.map((line) => ` ${line}`), ...lines.map((line) => `+${line}`)].join("\n");
	return `@@ -1,${before.length} +1,${before.length + lines.length} @@\n${body}`;
}

function rulesHit(path: string, patch: string): string[] {
	return findCostPatterns(path, parsePatch(patch).hunks).map((finding) => finding.ruleId);
}

describe("cost rules", () => {
	it("every rule names a cost driver and a severity", () => {
		for (const rule of COST_RULES) {
			expect(["db_iops", "memory", "compute", "egress", "log_ingest", "storage"]).toContain(rule.driver);
			expect(["high", "medium", "low"]).toContain(rule.severity);
		}
	});

	it("finds a query inside a loop", () => {
		const patch = added(["  const order = await db.orders.findOne({ userId: user.id });"], ["for (const user of users) {"]);
		expect(rulesHit("src/api/orders.ts", patch)).toContain("query.in_loop");
		expect(rulesHit("src/api/orders.ts", added(["const order = await db.orders.findOne({ id });"]))).not.toContain("query.in_loop");
	});

	it("finds unbounded and star queries", () => {
		expect(rulesHit("app/models.py", added(["users = User.objects.all()"]))).toContain("query.unbounded");
		expect(rulesHit("app/models.py", added(["users = User.objects.all()[:100]"]))).not.toContain("query.unbounded");
		expect(rulesHit("app/report.sql.ts", added(['const sql = "SELECT * FROM events WHERE day = ?";']))).toContain("sql.select_star");
		expect(rulesHit("app/report.ts", added(["const rows = await repo.findMany();"]))).toContain("query.unbounded");
	});

	it("finds a list call without pagination and lets a paginated one through", () => {
		expect(rulesHit("lib/s3.py", added(["resp = s3.list_objects_v2(Bucket=bucket)"]))).toContain("net.list_without_pagination");
		expect(rulesHit("lib/s3.py", added(["paginator = s3.get_paginator('list_objects_v2')", "for page in paginator.paginate(Bucket=bucket):"]))).not.toContain("net.list_without_pagination");
	});

	it("finds a whole file read, a client per call, and a retry loop without backoff", () => {
		expect(rulesHit("lib/import.ts", added(["const data = fs.readFileSync(path, 'utf8');"]))).toContain("io.whole_file_in_memory");
		expect(rulesHit("lib/upload.ts", added(["  const client = new S3Client({ region });"], ["export async function upload(file) {"]))).toContain("net.client_per_call");
		expect(rulesHit("lib/fetch.py", added(["for attempt in range(retries):", "    resp = requests.get(url)"]))).toContain("retry.no_backoff");
		expect(rulesHit("lib/fetch.py", added(["for attempt in range(retries):", "    resp = requests.get(url)", "    time.sleep(2 ** attempt)"]))).not.toContain("retry.no_backoff");
	});

	it("skips tests, vendored code and data files", () => {
		expect(isRuleTarget("src/api/orders.test.ts")).toBe(false);
		expect(isRuleTarget("node_modules/x/index.js")).toBe(false);
		expect(isRuleTarget("data/seed.json")).toBe(false);
		expect(isRuleTarget("src/api/orders.ts")).toBe(true);
		expect(rulesHit("src/api/orders.test.ts", added(["  const order = await db.orders.findOne({});"], ["for (const user of users) {"]))).toEqual([]);
	});

	it("reports the new-file line number and a bounded excerpt", () => {
		const [finding] = findCostPatterns("lib/s3.py", parsePatch(added(["resp = s3.list_objects_v2(Bucket=bucket)"], ["import boto3"])).hunks);
		expect(finding.line).toBe(2);
		expect(finding.excerpt).toBe("resp = s3.list_objects_v2(Bucket=bucket)");
	});
});
