import type { LedgerInput } from "@/lib/platform/finance/chargeback/allocate";
import type { RepoProjectRow, RepoProjects } from "./shared";

// SHIELD: cost by repository — the organisation's spend per Shield360 project
// and environment (Organization -> Project -> environment): each
// environment's cost ledger, read as the chargeback statement reads them
// (chargeback/statement.ts readEnvironmentLedgers), added up per project.

const cents = (v: number) => Math.round(v * 100) / 100;

export function groupProjects(input: { ledgers: Pick<LedgerInput, "tenantId" | "projectId" | "projectName" | "environment" | "ledger">[]; skipped: number; currentTenantId: string }): RepoProjects {
	const byProject = new Map<string, RepoProjectRow>();
	for (const l of input.ledgers) {
		const key = l.projectId ?? l.projectName;
		const row = byProject.get(key) ?? { projectId: l.projectId, projectName: l.projectName, total: 0, estimated: 0, environments: [] };
		row.total += l.ledger.total;
		row.estimated += l.ledger.estimated;
		row.environments.push({
			tenantId: l.tenantId,
			environment: l.environment,
			total: cents(l.ledger.total),
			estimated: cents(l.ledger.estimated),
			current: l.tenantId === input.currentTenantId,
		});
		byProject.set(key, row);
	}
	const rows = Array.from(byProject.values())
		.map((r) => ({ ...r, total: cents(r.total), estimated: cents(r.estimated), environments: r.environments.sort((a, b) => b.total - a.total) }))
		.sort((a, b) => b.total - a.total || a.projectName.localeCompare(b.projectName));
	return { available: true, rows, total: cents(rows.reduce((n, r) => n + r.total, 0)), skipped: input.skipped };
}
