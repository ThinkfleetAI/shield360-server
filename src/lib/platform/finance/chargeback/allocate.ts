import getMessage from "@/constants/messages";
import type { FinanceLedger } from "@/lib/platform/finance/ledger";
import type {
	AllocationMethod,
	AllocationTarget,
	ChargebackMode,
	ChargebackStatement,
	CostCentreKind,
	CostCentreStatement,
	StatementLedger,
	StatementLine,
} from "@/lib/platform/finance/chargeback/shared";

// SHIELD: chargeback — splitting each environment's cost ledger between cost
// centres. Pure: the ledgers are read elsewhere (statement.ts) from the one
// shared ledger function, and nothing here prices or queries anything.
//
// For each environment's ledger:
//
//   1. Each department row (seats and priced usage of the people in it) goes
//      to the cost centre its department — or team — is mapped to, else to
//      its project's cost centre, else it is unallocated.
//   2. The ledger's "no one carries it" part (unassigned seats, plan charges,
//      bills that cannot be split by person) is the shared pool. A mapped API
//      key's bill is taken from that pool first, up to what the pool holds:
//      beyond that the key's usage is already inside the department rows as
//      priced usage, and taking it again would count it twice.
//   3. What is left of the pool is split by the project's allocation rule (or
//      the organisation-wide one): evenly, by usage (each target's share of
//      what was placed directly in steps 1–2 across the statement), or by
//      fixed percentages, the rest of which stays unallocated. With no rule it
//      goes to the project's cost centre, else it is unallocated.
//   4. A negative pool (people's priced usage above what was billed) is shown
//      as an unallocated adjustment, never spread as a credit.
//
// Every line keeps its share of the ledger's estimated part, pro rata, so a
// chargeback can charge what is billed and show what is still an estimate.
// allocated + unallocated = the ledgers' total, to the cent, always.

export type LedgerInput = {
	tenantId: string;
	projectId: string | null;
	projectName: string;
	environment: string;
	ledger: FinanceLedger;
};

export type AllocationInput = {
	ledgers: LedgerInput[];
	costCentres: { id: string; name: string; code: string }[];
	mappings: { kind: CostCentreKind; value: string; costCentreId: string }[];
	rules: { id: string; name: string; projectId: string | null; method: AllocationMethod; targets: AllocationTarget[]; enabled: boolean }[];
};

export type AllocationResult = Pick<
	ChargebackStatement,
	"total" | "estimated" | "allocated" | "unallocated" | "costCentres" | "unallocatedLines" | "ledgers" | "notes" | "checks"
>;

const cents = (v: number) => Math.round(v * 100) / 100;
const toCents = (v: number) => Math.round(v * 100);
const money = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const lower = (v: string) => v.trim().toLowerCase();

/** Splits `amount` by weights to the cent; the cents left by rounding go to the largest shares. */
export function splitByWeights(amount: number, weights: number[]): number[] {
	const total = weights.reduce((a, b) => a + Math.max(0, b), 0);
	if (!weights.length || total <= 0) return weights.map(() => 0);
	const whole = toCents(amount);
	const raw = weights.map((w) => (Math.max(0, w) / total) * whole);
	const floored = raw.map((v) => Math.floor(v));
	let left = whole - floored.reduce((a, b) => a + b, 0);
	const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
	for (let k = 0; left > 0 && k < order.length; k++, left--) floored[order[k].i] += 1;
	return floored.map((c) => c / 100);
}

export function allocate(input: AllocationInput): AllocationResult {
	const m = getMessage();
	const centres = new Map(input.costCentres.map((c) => [c.id, c]));
	const mapOf = (kind: CostCentreKind) =>
		new Map(input.mappings.filter((x) => x.kind === kind && centres.has(x.costCentreId)).map((x) => [kind === "project" || kind === "api_key" ? x.value : lower(x.value), x.costCentreId]));
	const byDepartment = mapOf("department");
	const byTeam = mapOf("team");
	const byProject = mapOf("project");
	const byKey = mapOf("api_key");
	const centreName = (id: string) => centres.get(id)?.name ?? id;

	const lines: StatementLine[] = [];
	const notes: string[] = [];
	const pools: { input: LedgerInput; amount: number; estShare: number }[] = [];

	// Pass 1: what each ledger places directly.
	for (const item of input.ledgers) {
		const L = item.ledger;
		const where = `${item.projectName} / ${item.environment}`;
		const estShare = L.total > 0 ? Math.min(1, Math.max(0, L.estimated / L.total)) : 0;
		const projectCentre = item.projectId ? byProject.get(item.projectId) : undefined;
		const line = (patch: Omit<StatementLine, "tenantId" | "projectId" | "projectName" | "environment" | "estimated"> & { estimated?: number }): StatementLine => ({
			tenantId: item.tenantId,
			projectId: item.projectId,
			projectName: item.projectName,
			environment: item.environment,
			estimated: patch.estimated ?? cents(patch.amount * estShare),
			...patch,
		});

		for (const row of L.byDepartment) {
			const viaDepartment = byDepartment.get(lower(row.key));
			const viaTeam = viaDepartment ? undefined : byTeam.get(lower(row.key));
			const centre = viaDepartment ?? viaTeam ?? projectCentre ?? null;
			const how = viaDepartment
				? m.CHARGEBACK_HOW_DEPARTMENT(row.label, where, centreName(viaDepartment))
				: viaTeam
					? m.CHARGEBACK_HOW_TEAM(row.label, where, centreName(viaTeam))
					: projectCentre
						? m.CHARGEBACK_HOW_DEPARTMENT_PROJECT(row.label, where, centreName(projectCentre))
						: m.CHARGEBACK_HOW_DEPARTMENT_UNMAPPED(row.label, where);
			lines.push(line({ costCentreId: centre, source: "department", key: row.key, label: row.label, amount: cents(row.amount), how, ruleId: null }));
		}

		let pool = cents(L.unattributed);
		for (const key of L.byKey ?? []) {
			const centre = byKey.get(key.key);
			if (!centre) continue;
			const take = cents(Math.min(key.amount, Math.max(0, pool)));
			if (take < key.amount) notes.push(m.CHARGEBACK_NOTE_KEY_CAPPED(key.label, where, money(key.amount), money(take)));
			if (take <= 0) continue;
			pool = cents(pool - take);
			lines.push(line({ costCentreId: centre, source: "api_key", key: key.key, label: key.label, amount: take, how: m.CHARGEBACK_HOW_KEY(key.label, where, money(key.amount), centreName(centre)), ruleId: null }));
		}
		pools.push({ input: item, amount: pool, estShare });
	}

	// What each cost centre took directly: the weights of "by usage".
	const direct = new Map<string, number>();
	for (const l of lines) if (l.costCentreId) direct.set(l.costCentreId, (direct.get(l.costCentreId) ?? 0) + l.amount);

	// Pass 2: the shared pools.
	for (const { input: item, amount, estShare } of pools) {
		if (amount === 0) continue;
		const where = `${item.projectName} / ${item.environment}`;
		const base = { tenantId: item.tenantId, projectId: item.projectId, projectName: item.projectName, environment: item.environment, key: "shared", label: m.CHARGEBACK_SHARED_LABEL };
		const push = (costCentreId: string | null, value: number, how: string, ruleId: string | null, source: StatementLine["source"] = "shared") => {
			if (value === 0) return;
			lines.push({ ...base, source, costCentreId, amount: value, estimated: cents(value * estShare), how, ruleId });
		};
		if (amount < 0) {
			push(null, amount, m.CHARGEBACK_HOW_ADJUSTMENT(where, money(-amount)), null, "adjustment");
			continue;
		}
		const rule =
			input.rules.find((r) => r.enabled && r.projectId && r.projectId === item.projectId) ??
			input.rules.find((r) => r.enabled && !r.projectId) ??
			null;
		const targets = rule ? rule.targets.filter((t) => centres.has(t.costCentreId)) : [];
		if (rule && targets.length) {
			if (rule.method === "fixed") {
				const parts = targets.map((t) => Math.max(0, t.percent ?? 0));
				const share = Math.min(100, parts.reduce((a, b) => a + b, 0));
				const placed = cents((amount * share) / 100);
				const split = splitByWeights(placed, parts);
				targets.forEach((t, i) => push(t.costCentreId, split[i], m.CHARGEBACK_HOW_FIXED(where, rule.name, parts[i], money(amount)), rule.id));
				const rest = cents(amount - placed);
				if (rest !== 0) push(null, rest, m.CHARGEBACK_HOW_FIXED_REST(where, rule.name, cents(100 - share)), rule.id);
				continue;
			}
			const weights = rule.method === "even" ? targets.map(() => 1) : targets.map((t) => direct.get(t.costCentreId) ?? 0);
			if (weights.reduce((a, b) => a + Math.max(0, b), 0) > 0) {
				const split = splitByWeights(amount, weights);
				const totalWeight = weights.reduce((a, b) => a + Math.max(0, b), 0);
				targets.forEach((t, i) =>
					push(
						t.costCentreId,
						split[i],
						rule.method === "even"
							? m.CHARGEBACK_HOW_EVEN(where, rule.name, targets.length, money(amount))
							: m.CHARGEBACK_HOW_USAGE(where, rule.name, Math.round((Math.max(0, weights[i]) / totalWeight) * 1000) / 10, money(amount)),
						rule.id
					)
				);
				continue;
			}
			notes.push(m.CHARGEBACK_NOTE_NO_USAGE(rule.name, where));
			push(null, amount, m.CHARGEBACK_HOW_SHARED_UNMAPPED(where), rule.id);
			continue;
		}
		const projectCentre = item.projectId ? byProject.get(item.projectId) : undefined;
		if (projectCentre) push(projectCentre, amount, m.CHARGEBACK_HOW_SHARED_PROJECT(where, centreName(projectCentre)), null);
		else push(null, amount, m.CHARGEBACK_HOW_SHARED_UNMAPPED(where), null);
	}

	const statements: CostCentreStatement[] = input.costCentres
		.map((c) => {
			const own = lines.filter((l) => l.costCentreId === c.id);
			const amount = cents(own.reduce((a, l) => a + l.amount, 0));
			const estimated = cents(own.reduce((a, l) => a + l.estimated, 0));
			return { id: c.id, name: c.name, code: c.code, amount, estimated, billed: cents(amount - estimated), lines: own };
		})
		.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
	const unallocatedLines = lines.filter((l) => !l.costCentreId);

	const total = cents(input.ledgers.reduce((a, l) => a + l.ledger.total, 0));
	const estimated = cents(input.ledgers.reduce((a, l) => a + l.ledger.estimated, 0));
	const allocated = cents(statements.reduce((a, s) => a + s.amount, 0));
	const unallocated = cents(unallocatedLines.reduce((a, l) => a + l.amount, 0));
	const ledgers: StatementLedger[] = input.ledgers.map((l) => ({
		tenantId: l.tenantId,
		projectId: l.projectId,
		projectName: l.projectName,
		environment: l.environment,
		total: l.ledger.total,
		estimated: l.ledger.estimated,
		billedShare: l.ledger.billedShare,
		unattributed: l.ledger.unattributed,
		lastBillDay: l.ledger.freshness.lastBillDay,
		checksOk: Object.values(l.ledger.checks).every(Boolean),
	}));
	return {
		total,
		estimated,
		allocated,
		unallocated,
		costCentres: statements,
		unallocatedLines,
		ledgers,
		notes,
		checks: { reconciles: Math.abs(allocated + unallocated - total) < 0.01, ledgersReconcile: ledgers.every((l) => l.checksOk) },
	};
}

/** What a cost centre is charged under the mode: billed money in chargeback, everything (labelled) in showback. */
export function chargeOf(statement: Pick<CostCentreStatement, "amount" | "billed">, mode: ChargebackMode): number {
	return mode === "chargeback" ? statement.billed : statement.amount;
}
