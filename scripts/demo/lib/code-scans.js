// SHIELD: the demo's repository scans — what `shield360 scan` found in
// Northwind's apps, for Security → Code security and Costs → Cost of code.
// Files and lines of the cost findings that have a call site in infra.js's
// CALL_SITES match it, so those are ranked by what they cost at runtime; the
// rest read "Not seen running". Rule ids and titles are the CLI's own
// (cli/internal/codescan/rules); a test keeps them equal.

const { createHash } = require("crypto");

const DAY = 86_400_000;
const HOUR = 3_600_000;

const fingerprint = (...parts) => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);

/** Cost rules and security rules the demo's scans report, with their CLI titles. */
const COST_TITLES = {
	"cost.db-query-in-loop": "Database query inside a loop (N+1)",
	"cost.remote-call-in-loop": "Network or cloud API call inside a loop",
	"cost.select-star": "SELECT * reads every column",
	"cost.offset-pagination": "OFFSET pagination reads every skipped row",
	"cost.unbounded-find-many": "findMany with no where and no take reads the whole table",
	"cost.tight-polling": "Polling more often than every 10 seconds",
	"cost.linear-search-in-loop": "Array search inside a loop (quadratic)",
	"cost.log-whole-body": "Whole request or response body written to the logs",
	"py.cost.select-star": "SELECT * reads every column",
	"py.cost.llm-call-in-loop": "Model call inside a loop",
	"py.cost.tight-polling": "Polling more often than every 10 seconds",
};

const REPOSITORIES = [
	{
		app: "support-assistant",
		commit: "4f1c9ae27b3d",
		cost: [
			["cost.db-query-in-loop", "MEDIUM", "src/tickets/history.ts", 42],
			["cost.select-star", "LOW", "src/tickets/export.ts", 88],
			["cost.log-whole-body", "LOW", "src/api/handlers.ts", 31],
		],
		code: [["sql.request-to-query", "HIGH", "Request input reaching a SQL query, not as a parameter", ["CWE-89"], "src/tickets/search.ts", 57]],
		vulnerabilities: [
			["CVE-2021-23337", "HIGH", 7.2, "lodash", "4.17.20", "4.17.21", "npm", "Command injection in lodash template", ["CWE-77"]],
			// SHIELD: an AI component: a critical finding in the library the app calls its model through.
			["CVE-2023-36258", "CRITICAL", 9.8, "langchain", "0.0.199", "0.0.236", "npm", "Prompt injection leads to code execution in the chain runner", ["CWE-94"], true],
		],
		misconfigurations: [["DS-0002", "HIGH", "Container runs as root", "Dockerfile", 1]],
	},
	{
		app: "analytics-copilot",
		commit: "a92e07d1c4f6",
		cost: [
			["py.cost.select-star", "LOW", "app/reports/builder.py", 118],
			["py.cost.llm-call-in-loop", "MEDIUM", "app/insights/summarise.py", 57],
		],
		code: [["py.ai.llm-output-sql", "HIGH", "A model's reply reaching a SQL query", ["CWE-89"], "app/reports/nl_query.py", 74]],
		vulnerabilities: [["CVE-2024-35195", "MEDIUM", 5.6, "requests", "2.31.0", "2.32.0", "pypi", "Requests session keeps verify=False for later requests", ["CWE-670"]]],
		// SHIELD: a secret is its rule, file and line: there is no value anywhere.
		secrets: [["aws-access-key-id", "CRITICAL", "AWS access key committed to the repository", "config/settings.py", 18]],
	},
	{
		app: "internal-search",
		commit: "c03b51e8f7a2",
		cost: [
			["cost.remote-call-in-loop", "MEDIUM", "src/index/refresh.ts", 27],
			["cost.linear-search-in-loop", "LOW", "src/search/rank.ts", 64],
			["cost.tight-polling", "LOW", "src/index/watcher.ts", 12],
		],
		code: [],
		vulnerabilities: [["CVE-2024-30260", "MEDIUM", 3.9, "undici", "6.6.0", "6.11.1", "npm", "Authorization header kept across a cross-origin redirect", ["CWE-200"]]],
		misconfigurations: [["DS-0026", "LOW", "No health check in the image", "Dockerfile", 12]],
	},
	{
		app: "invoice-extractor",
		commit: "7de24b90a1c3",
		cost: [
			["py.cost.select-star", "LOW", "extractor/store.py", 64],
			["py.cost.tight-polling", "LOW", "extractor/queue.py", 23],
		],
		code: [],
		vulnerabilities: [],
	},
	{
		app: "contract-reviewer",
		commit: "1b8f6c32d9e4",
		cost: [["py.cost.llm-call-in-loop", "MEDIUM", "review/clauses.py", 91]],
		code: [],
		vulnerabilities: [["CVE-2024-56326", "HIGH", 7.8, "jinja2", "3.1.4", "3.1.5", "pypi", "Sandbox escape in template rendering", ["CWE-693"]]],
		misconfigurations: [["KSV-0014", "MEDIUM", "Root file system is not read-only", "deploy/deployment.yaml", 42]],
	},
	{
		app: "sales-email-drafter",
		commit: "e65a0f47b2d8",
		cost: [
			["cost.unbounded-find-many", "LOW", "src/templates/list.ts", 19],
			["cost.offset-pagination", "LOW", "src/drafts/history.ts", 33],
		],
		code: [],
		vulnerabilities: [["CVE-2023-45857", "MEDIUM", 6.5, "axios", "1.5.1", "1.6.0", "npm", "Request token sent to the wrong host", ["CWE-359"]]],
		secrets: [["generic-api-key", "HIGH", "API key committed in a test fixture", "test/fixtures/enrich.json", 7]],
	},
];

const findingBase = (ids, scanId, app, seen) => ({
	scanId,
	databaseConfigId: ids.databaseConfigId,
	app,
	aliases: [],
	packageName: null,
	packageVersion: null,
	fixedVersion: null,
	ecosystem: null,
	purl: null,
	cvss: null,
	cwe: [],
	publishedAt: null,
	line: null,
	resolution: null,
	aiComponent: false,
	firstSeenAt: seen,
});

/** SHIELD: what each kind of repository's lock file lists: [name, version, is an AI component]. */
const COMPONENTS = {
	npm: [["express", "4.21.2", false], ["pg", "8.13.1", false], ["zod", "3.24.1", false], ["undici", "6.21.1", false], ["lodash", "4.17.20", false], ["openai", "4.77.0", true], ["@anthropic-ai/sdk", "0.33.1", true], ["langchain", "0.0.199", true]],
	pypi: [["fastapi", "0.115.6", false], ["uvicorn", "0.32.1", false], ["pydantic", "2.10.4", false], ["sqlalchemy", "2.0.36", false], ["httpx", "0.28.1", false], ["openai", "1.58.1", true], ["anthropic", "0.42.0", true], ["tiktoken", "0.8.0", true]],
};

function buildCodeScans(ids, now) {
	const scans = [];
	const findings = [];
	const components = [];
	const statuses = [];
	REPOSITORIES.forEach((repo, index) => {
		const id = `demo_scan_${repo.app.replace(/-/g, "_")}`;
		const createdAt = new Date(now - (index + 1) * 3 * HOUR);
		const seen = new Date(now - (6 + index) * DAY);
		const base = () => findingBase(ids, id, repo.app, seen);
		for (const [ruleId, severity, file, line] of repo.cost) {
			findings.push({ ...base(), id: `${id}_${findings.length}`, kind: "cost", fingerprint: fingerprint("cost", repo.app, ruleId, file, line), ruleId, severity, title: COST_TITLES[ruleId], file, line });
		}
		for (const [ruleId, severity, title, cwe, file, line] of repo.code) {
			findings.push({ ...base(), id: `${id}_${findings.length}`, kind: "code", fingerprint: fingerprint("code", repo.app, ruleId, file, line), ruleId, severity, title, cwe, file, line, aiComponent: /(^|\.)ai\./.test(ruleId) });
		}
		// SHIELD: committed secrets and failed configuration checks.
		for (const [kind, rows] of [["secret", repo.secrets ?? []], ["misconfiguration", repo.misconfigurations ?? []]]) {
			for (const [ruleId, severity, title, file, line] of rows) {
				const print = fingerprint(kind, repo.app, ruleId, file, line);
				findings.push({ ...base(), id: `${id}_${findings.length}`, kind, fingerprint: print, ruleId, severity, title, file, line });
				// A team's decision, which outlives the next scan.
				if (ruleId === "DS-0026") statuses.push({ id: "demo_code_status_1", databaseConfigId: ids.databaseConfigId, fingerprint: print, status: "accepted_risk", note: "Probes are set in the deployment.", updatedByUserId: ids.userId });
			}
		}
		for (const [ruleId, severity, cvss, pkg, version, fixed, ecosystem, title, cwe, ai] of repo.vulnerabilities) {
			findings.push({
				...base(),
				id: `${id}_${findings.length}`,
				kind: "vulnerability",
				fingerprint: fingerprint("vulnerability", repo.app, ruleId, pkg, ""),
				ruleId,
				severity,
				cvss,
				title,
				cwe,
				packageName: pkg,
				packageVersion: version,
				fixedVersion: fixed,
				ecosystem,
				purl: `pkg:${ecosystem}/${pkg}@${version}`,
				file: ecosystem === "npm" ? "package-lock.json" : "requirements.txt",
				aiComponent: Boolean(ai),
				resolution: `Upgrade to ${fixed}.`,
			});
		}
		const vulnerabilities = repo.vulnerabilities.map((v) => v[1].toLowerCase());
		const packages = COMPONENTS[repo.app.startsWith("support") || repo.app.startsWith("internal") || repo.app.startsWith("sales") ? "npm" : "pypi"];
		packages.forEach(([name, version, aiComponent], c) => {
			const ecosystem = packages === COMPONENTS.npm ? "npm" : "pypi";
			components.push({ id: `${id}_component_${c + 1}`, scanId: id, databaseConfigId: ids.databaseConfigId, app: repo.app, name, version, ecosystem, purl: `pkg:${ecosystem}/${name}@${version}`, direct: c < 5, file: ecosystem === "npm" ? "package-lock.json" : "requirements.txt", aiComponent });
		});
		const scan = {
			id,
			databaseConfigId: ids.databaseConfigId,
			app: repo.app,
			targetType: "repository",
			targetName: `github.com/northwind-demo/${repo.app}`,
			commit: repo.commit,
			branch: "main",
			scanner: "trivy",
			scannerVersion: "0.58.1",
			critical: vulnerabilities.filter((s) => s === "critical").length,
			high: vulnerabilities.filter((s) => s === "high").length,
			medium: vulnerabilities.filter((s) => s === "medium").length,
			low: 0,
			codeFindings: repo.code.length,
			misconfigurations: (repo.misconfigurations ?? []).length,
			secrets: (repo.secrets ?? []).length,
			components: packages.length,
			aiComponents: packages.filter((p) => p[2]).length,
			uploadedBy: "api-key",
			createdAt,
		};
		scans.push(scan);
		// SHIELD: an earlier scan each, so Scans has history. Findings stay on the latest, as the app keeps them.
		scans.push({ ...scan, id: `${id}_previous`, commit: fingerprint(repo.commit).slice(0, 12), critical: 0, createdAt: new Date(createdAt.getTime() - 7 * DAY) });
	});
	return { scans, findings, components, statuses };
}

module.exports = { buildCodeScans, COST_TITLES, REPOSITORIES };
