// An in-memory stand-in for the Prisma models agent tests use, so the run
// lifecycle, scoping and route tests exercise real queries against real rows
// without a database. Supports the subset of Prisma the code under test uses:
// equality, in / not / lt / lte / gt / gte, OR / NOT, relation includes and
// selects, orderBy, take, cursor pagination and _count.

type Row = Record<string, any>;
type Where = Record<string, any>;

let counter = 0;
const newId = (prefix: string) => `${prefix}${(++counter).toString(36).padStart(6, "0")}`;

const RELATIONS: Record<string, Record<string, { table: string; local: string; foreign: string; many?: boolean }>> = {
	agentTestSuite: {
		target: { table: "agentTestTarget", local: "targetId", foreign: "id" },
		project: { table: "project", local: "projectId", foreign: "id" },
		runs: { table: "agentTestRun", local: "id", foreign: "suiteId", many: true },
	},
	agentTestTarget: {
		project: { table: "project", local: "projectId", foreign: "id" },
		suites: { table: "agentTestSuite", local: "id", foreign: "targetId", many: true },
	},
	agentTestRun: {
		suite: { table: "agentTestSuite", local: "suiteId", foreign: "id" },
		results: { table: "agentTestResult", local: "id", foreign: "runId", many: true },
	},
	agentTestResult: { run: { table: "agentTestRun", local: "runId", foreign: "id" } },
	databaseConfig: { project: { table: "project", local: "projectId", foreign: "id" } },
	agentIdentity: {},
	project: {},
};

const DEFAULTS: Record<string, () => Row> = {
	agentTestTarget: () => ({ settings: {} }),
	agentTestSuite: () => ({ description: "", builtinKey: null, targetId: null, schedule: null, nextRunAt: null, enabled: true }),
	agentTestRun: () => ({
		status: "queued",
		requestedBy: null,
		ciContext: {},
		total: 0,
		passed: 0,
		failed: 0,
		errored: 0,
		passRate: null,
		regressions: 0,
		regressedTests: [],
		previousRunId: null,
		tokens: 0,
		costUsd: null,
		error: null,
		runnerVersion: null,
		queuedAt: new Date(),
		startedAt: null,
		finishedAt: null,
		leaseExpiresAt: null,
		redTeam: null,
	}),
	agentTestResult: () => ({ description: "", score: null, error: null, assertions: [], transcript: {}, latencyMs: null, tokens: null, category: null, strategy: null }),
	agentIdentity: () => ({ revokedAt: null }),
	databaseConfig: () => ({}),
	project: () => ({}),
};

function compare(a: any, b: any): number {
	const av = a instanceof Date ? a.getTime() : a;
	const bv = b instanceof Date ? b.getTime() : b;
	if (av === bv) return 0;
	if (av === null || av === undefined) return -1;
	if (bv === null || bv === undefined) return 1;
	return av < bv ? -1 : 1;
}

const isOperatorObject = (value: any) =>
	value && typeof value === "object" && !(value instanceof Date) && !Array.isArray(value) && Object.keys(value).some((k) => ["in", "not", "lt", "lte", "gt", "gte", "equals"].includes(k));

export class FakePrisma {
	tables: Record<string, Row[]> = {};

	constructor() {
		this.reset();
	}

	reset() {
		this.tables = { agentTestTarget: [], agentTestSuite: [], agentTestRun: [], agentTestResult: [], agentIdentity: [], databaseConfig: [], project: [] };
	}

	matches(table: string, row: Row, where: Where | undefined): boolean {
		if (!where) return true;
		for (const [key, condition] of Object.entries(where)) {
			if (condition === undefined) continue;
			if (key === "OR") {
				if (!(condition as Where[]).some((w) => this.matches(table, row, w))) return false;
				continue;
			}
			if (key === "AND") {
				if (!(condition as Where[]).every((w) => this.matches(table, row, w))) return false;
				continue;
			}
			if (key === "NOT") {
				const list = Array.isArray(condition) ? condition : [condition];
				if (list.some((w: Where) => this.matches(table, row, w))) return false;
				continue;
			}
			const relation = RELATIONS[table]?.[key];
			if (relation && !relation.many) {
				const related = this.tables[relation.table].find((r) => r[relation.foreign] === row[relation.local]);
				if (!related || !this.matches(relation.table, related, condition)) return false;
				continue;
			}
			const value = row[key];
			if (isOperatorObject(condition)) {
				if ("equals" in condition && compare(value, condition.equals) !== 0) return false;
				if ("in" in condition && !condition.in.some((v: any) => compare(v, value) === 0)) return false;
				if ("not" in condition) {
					const not = condition.not;
					if (isOperatorObject(not)) {
						if (this.matches(table, row, { [key]: not })) return false;
					} else if (compare(value ?? null, not) === 0) return false;
				}
				if ("lt" in condition && !(value !== null && value !== undefined && compare(value, condition.lt) < 0)) return false;
				if ("lte" in condition && !(value !== null && value !== undefined && compare(value, condition.lte) <= 0)) return false;
				if ("gt" in condition && !(value !== null && value !== undefined && compare(value, condition.gt) > 0)) return false;
				if ("gte" in condition && !(value !== null && value !== undefined && compare(value, condition.gte) >= 0)) return false;
				continue;
			}
			if (compare(value ?? null, condition) !== 0) return false;
		}
		return true;
	}

	shape(table: string, row: Row, args: { select?: Row; include?: Row } = {}): Row {
		const resolve = (key: string, spec: any) => {
			if (key === "_count") {
				const counts: Row = {};
				for (const name of Object.keys(spec.select || {})) {
					const relation = RELATIONS[table][name];
					counts[name] = this.tables[relation.table].filter((r) => r[relation.foreign] === row[relation.local]).length;
				}
				return counts;
			}
			const relation = RELATIONS[table]?.[key];
			if (!relation) return row[key];
			const nested = spec === true ? {} : spec;
			if (relation.many) {
				let rows = this.tables[relation.table].filter((r) => r[relation.foreign] === row[relation.local] && this.matches(relation.table, r, nested.where));
				rows = this.order(rows, nested.orderBy);
				if (nested.take) rows = rows.slice(0, nested.take);
				return rows.map((r) => this.shape(relation.table, r, nested));
			}
			const related = this.tables[relation.table].find((r) => r[relation.foreign] === row[relation.local]);
			return related ? this.shape(relation.table, related, nested) : null;
		};
		if (args.select) {
			const out: Row = {};
			for (const [key, spec] of Object.entries(args.select)) if (spec) out[key] = resolve(key, spec);
			return out;
		}
		const out: Row = { ...row };
		for (const [key, spec] of Object.entries(args.include || {})) if (spec) out[key] = resolve(key, spec);
		return out;
	}

	order(rows: Row[], orderBy: any): Row[] {
		if (!orderBy) return rows;
		const list = Array.isArray(orderBy) ? orderBy : [orderBy];
		return [...rows].sort((a, b) => {
			for (const spec of list) {
				const [field, direction] = Object.entries(spec)[0] as [string, any];
				const dir = typeof direction === "string" ? direction : direction?.sort || "asc";
				const c = compare(a[field], b[field]);
				if (c !== 0) return dir === "desc" ? -c : c;
			}
			return 0;
		});
	}

	model(table: string) {
		const findMany = async (args: any = {}) => {
			let rows = this.tables[table].filter((r) => this.matches(table, r, args.where));
			rows = this.order(rows, args.orderBy);
			if (args.cursor) {
				const index = rows.findIndex((r) => r.id === args.cursor.id);
				rows = rows.slice(index + (args.skip || 0));
			}
			if (args.take) rows = rows.slice(0, args.take);
			return rows.map((r) => this.shape(table, r, args));
		};
		const create = async ({ data, select, include }: any) => {
			const now = new Date();
			const row = { id: newId(table.slice(0, 3)), createdAt: now, updatedAt: now, ...DEFAULTS[table](), ...data };
			this.tables[table].push(row);
			return this.shape(table, row, { select, include });
		};
		return {
			findMany,
			findFirst: async (args: any = {}) => (await findMany({ ...args, take: 1 }))[0] ?? null,
			findUnique: async (args: any) => (await findMany({ ...args, take: 1 }))[0] ?? null,
			count: async (args: any = {}) => this.tables[table].filter((r) => this.matches(table, r, args.where)).length,
			create,
			createMany: async ({ data }: any) => {
				for (const item of data) await create({ data: item });
				return { count: data.length };
			},
			update: async ({ where, data, select, include }: any) => {
				const row = this.tables[table].find((r) => this.matches(table, r, where));
				if (!row) throw new Error(`${table} not found`);
				Object.assign(row, data, { updatedAt: new Date() });
				return this.shape(table, row, { select, include });
			},
			updateMany: async ({ where, data }: any) => {
				const rows = this.tables[table].filter((r) => this.matches(table, r, where));
				for (const row of rows) Object.assign(row, data, { updatedAt: new Date() });
				return { count: rows.length };
			},
			delete: async ({ where }: any) => {
				const index = this.tables[table].findIndex((r) => this.matches(table, r, where));
				if (index < 0) throw new Error(`${table} not found`);
				const [row] = this.tables[table].splice(index, 1);
				// The cascades schema.prisma declares.
				if (table === "agentTestSuite") this.cascade("agentTestRun", "suiteId", row.id);
				if (table === "agentTestRun") this.cascade("agentTestResult", "runId", row.id);
				if (table === "agentTestTarget") for (const suite of this.tables.agentTestSuite) if (suite.targetId === row.id) suite.targetId = null;
				return row;
			},
		};
	}

	cascade(table: string, field: string, id: string) {
		const removed = this.tables[table].filter((r) => r[field] === id);
		this.tables[table] = this.tables[table].filter((r) => r[field] !== id);
		if (table === "agentTestRun") for (const run of removed) this.cascade("agentTestResult", "runId", run.id);
	}

	get agentTestTarget() {
		return this.model("agentTestTarget");
	}
	get agentTestSuite() {
		return this.model("agentTestSuite");
	}
	get agentTestRun() {
		return this.model("agentTestRun");
	}
	get agentTestResult() {
		return this.model("agentTestResult");
	}
	get agentIdentity() {
		return this.model("agentIdentity");
	}
	get databaseConfig() {
		return this.model("databaseConfig");
	}
	get project() {
		return this.model("project");
	}
}

export const fakePrisma = new FakePrisma();

/** Two organisations, each with a project and a database config (tenant). */
export function seedTenants(prisma: FakePrisma = fakePrisma) {
	prisma.tables.project.push({ id: "proj_a", organisationId: "org_a" }, { id: "proj_b", organisationId: "org_b" });
	prisma.tables.databaseConfig.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	return {
		a: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", userId: "user_a", via: "session" as const },
		b: { organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", userId: "user_b", via: "session" as const },
	};
}
