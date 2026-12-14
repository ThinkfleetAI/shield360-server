/**
 * SHIELD: product modules — which route handlers the module gate reaches.
 *
 * A route in a module (not core) is refused when the organisation does not
 * hold that module, at the choke points in lib/modules/enforcement.ts. This
 * test reads every route file and fails for a handler of a module route that
 * reaches none of them, unless the path is on the runtime list (enforcement,
 * SDK fetches: never gated) or is a scheduled job below, which skips
 * organisations without the module itself (lib/modules/jobs.ts).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";
import { isRuntimeApiPath, moduleForApiPath } from "@/lib/modules/routes";

const SRC = join(__dirname, "../../..");
const API_ROOT = join(SRC, "app/api");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function routeFiles(dir: string, acc: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) routeFiles(full, acc);
		else if (name === "route.ts") acc.push(full);
	}
	return acc;
}

/** The text a handler export is built from: its expression, or the whole file for a function export. Null when not exported. */
function exportSource(source: string, method: string, depth = 0): string | null {
	const constant = source.match(new RegExp(`export const ${method}\\s*=([\\s\\S]*?)(?:;\\s*\\n|\\n\\s*\\n|$)`));
	if (constant) {
		// SHIELD: Next.js 15 — withResolvedParams (lib/next/route-params.ts) only awaits params; look inside it.
		let expr = constant[1].trim().replace(/^withResolvedParams\(([\s\S]*)\)$/, "$1");
		const alias = expr.trim();
		if (/^[A-Za-z_]\w*$/.test(alias) && new RegExp(`(?:^|\\n)(?:async )?function ${alias}\\b`).test(source)) return source;
		if (/^[A-Za-z_]\w*$/.test(alias)) {
			const decl = source.match(new RegExp(`const ${alias}\\s*=([\\s\\S]*?)(?:;\\s*\\n|\\n\\s*\\n)`));
			if (decl) expr = decl[1];
		}
		return expr;
	}
	if (new RegExp(`export (async )?function ${method}\\b`).test(source)) return source;
	const reexport = source.match(new RegExp(`export \\{[^}]*\\b${method}\\b[^}]*\\} from ["']@/([^"']+)["']`));
	if (reexport && depth < 3) {
		const target = [join(SRC, `${reexport[1]}.ts`), join(SRC, reexport[1], "route.ts")].find((p) => existsSync(p));
		return target ? exportSource(readFileSync(target, "utf8"), method, depth + 1) ?? "" : "";
	}
	return null;
}

const GATES =
	/\b(withRouteAccess|withPermission|withCurrentOrganisationPermission|withEntitledPermission|withMemoryAccess|withScannerAccess|withGovernanceAccess|withModuleAccess|requireRouteAccess|requireCurrentOrganisationPermission|requireCurrentOrganisationEntitledPermission|refuseMissingModule)\(/;

function gated(text: string, method: string): boolean {
	if (GATES.test(text)) return true;
	// withAudit gates changes only.
	return method !== "GET" && /\bwithAudit\(/.test(text);
}

/** Scheduled jobs: authenticated by the cron secret, and skip organisations without the module inside (lib/modules/jobs.ts). */
const JOBS = new Set<string>([
	"POST /api/agent-tests/cron",
	"POST /api/ai-code/cron",
	"POST /api/analyst/cron",
	"POST /api/analyst/checks/cron",
	// SHIELD: AI Defense — the missed-threat detectors.
	"POST /api/analyst/missed-threats/cron",
	// SHIELD: AI Defense — the log pattern miner.
	"POST /api/analyst/log-patterns/cron",
	"POST /api/budgets/cron",
	// SHIELD: behavior engine.
	"POST /api/behavior/cron",
	"POST /api/log-metrics/cron",
	// SHIELD: feature flags — scheduled rollout steps.
	"POST /api/flags/cron",
	// SHIELD: the AI spend & risk report's monthly email.
	"POST /api/reports/ai-spend-risk/cron",
	"POST /api/governance/controls/history/cron",
	"POST /api/governance/risks/cron",
	// SHIELD: RASP learning mode — the daily learning run.
	"POST /api/app-security/rasp/learning/cron",
	// SHIELD: behavior profiles — the scheduled learning run.
	"POST /api/app-security/rasp/behavior-profile/cron",
	// SHIELD: virtual patching — the scheduled auto-retire of Known CVEs protections.
	"POST /api/security/virtual-patching/retire",
	// SHIELD: virtual patching — the daily advisory import, and CVE impact detection after it (import-store.ts gates environments by module).
	"POST /api/security/virtual-patching/import",
	// SHIELD: code security — the daily dependency match.
	"POST /api/code-security/cron",
	"POST /api/inspection/cron/scan",
	"POST /api/sequence-policies/cron/scan",
	"POST /api/rule-engine/detections/cron",
	// SHIELD: security — the scheduled evaluation run answers to the cron secret alone.
	"POST /api/evaluation/auto",
	"POST /api/integrations/siem/run",
	// SHIELD: email connectors — subscriptions, watches, the fallback read and the queue.
	"POST /api/security/email-connectors/cron",
	// SHIELD: account protection and email security.
	"POST /api/account-protection/cron",
	"POST /api/email-security/cron",
	// Kept running whatever is licensed: they keep data whole rather than
	// produce a module's results — the provenance chain's signed checkpoints
	// (tamper evidence) and the agent registry built from traces.
	"POST /api/provenance/cron/checkpoint",
	"POST /api/agents/materialize",
	// Schema migration of the OpenGround tables, not a feature.
	"POST /api/openground/migrate",
	"GET /api/openground/migrate",
]);

function scan() {
	const result = new Map<string, boolean>();
	for (const file of routeFiles(API_ROOT)) {
		const source = readFileSync(file, "utf8");
		const route = `/api/${relative(API_ROOT, file).replace(/\/?route\.ts$/, "")}`;
		const sample = route.replace(/\[\[?(?:\.\.\.)?([^\]]+)\]\]?/g, "sample-$1");
		const owner = moduleForApiPath(sample);
		if (!owner || owner === "core" || isRuntimeApiPath(sample)) continue;
		for (const method of METHODS) {
			const text = exportSource(source, method);
			if (text !== null) result.set(`${method} ${route}`, gated(text, method));
		}
	}
	return result;
}

describe("module gate coverage of route handlers", () => {
	const coverage = scan();

	it("finds the module routes", () => {
		expect(coverage.size).toBeGreaterThan(300);
	});

	it("reaches every handler of a module route, apart from the scheduled jobs", () => {
		const open = Array.from(coverage.entries())
			.filter(([key, reached]) => !reached && !JOBS.has(key))
			.map(([key]) => key)
			.sort();
		expect(open).toEqual([]);
	});

	it("keeps the job list honest: each is a module route the gate does not reach", () => {
		expect(Array.from(JOBS).filter((key) => coverage.get(key) !== false).sort()).toEqual([]);
	});
});
