// SHIELD: red team — an in-memory stand-in for the Prisma models red teaming
// uses, so scoping, the run lifecycle and the kill switches run real queries
// against real rows without a database. The subset the code uses: equality,
// in / lt / gt / not, increment, include of the target, orderBy createdAt, take.

type Row = Record<string, any>;
type Where = Record<string, any>;

let counter = 0;
const newId = () => `c${(++counter).toString(36).padStart(10, "0")}`;

function matches(row: Row, where: Where = {}): boolean {
	return Object.entries(where).every(([k, cond]) => {
		const v = row[k];
		// SHIELD: virtual patching — a compound unique key (databaseConfigId_advisory_asset_layer) is its fields.
		if (!(k in row) && k.includes("_") && cond && typeof cond === "object" && !Array.isArray(cond)) return matches(row, cond);
		if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
			if ("in" in cond && !cond.in.includes(v)) return false;
			if ("lt" in cond && !(v < cond.lt)) return false;
			if ("gt" in cond && !(v > cond.gt)) return false;
			if ("gte" in cond && !(v >= cond.gte)) return false;
			if ("not" in cond && (cond.not === null ? v === null || v === undefined : v === cond.not)) return false;
			return true;
		}
		if (cond instanceof Date) return v instanceof Date && v.getTime() === cond.getTime();
		return v === cond;
	});
}

function apply(row: Row, data: Row) {
	for (const [k, v] of Object.entries(data)) {
		if (v && typeof v === "object" && "increment" in v) row[k] = (row[k] ?? 0) + v.increment;
		else row[k] = v;
	}
	row.updatedAt = new Date();
}

function pick(row: Row, select?: Record<string, boolean>) {
	if (!select) return { ...row };
	return Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]));
}

export function createRedTeamDb() {
	const tables: Record<string, Row[]> = { redTeamSettings: [], redTeamTarget: [], redTeamRun: [], databaseConfig: [], virtualPatchVerification: [], virtualPatchDraft: [] };
	const withInclude = (row: Row, include?: Record<string, any>) => {
		const out = { ...row };
		if (include?.target) {
			const t = tables.redTeamTarget.find((x) => x.id === row.targetId);
			out.target = t ? pick(t, include.target.select) : null;
		}
		if (include?.project) {
			out.project = { organisationId: row.organisationId };
		}
		return out;
	};
	const model = (name: string, defaults: () => Row = () => ({}), key = "id") => ({
		findUnique: async ({ where, select, include }: any) => {
			const r = tables[name].find((x) => matches(x, where));
			return r ? (select ? pick(r, select) : withInclude(r, include)) : null;
		},
		findFirst: async ({ where, select, include }: any = {}) => {
			const r = tables[name].find((x) => matches(x, where));
			return r ? (select ? pick(r, select) : withInclude(r, include)) : null;
		},
		findMany: async ({ where, select, include, orderBy, take }: any = {}) => {
			let rows = tables[name].filter((x) => matches(x, where));
			if (orderBy?.createdAt) rows = [...rows].sort((a, b) => (orderBy.createdAt === "asc" ? 1 : -1) * (a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)));
			if (take) rows = rows.slice(0, take);
			return rows.map((r) => (select ? pick(r, select) : withInclude(r, include)));
		},
		count: async ({ where }: any = {}) => tables[name].filter((x) => matches(x, where)).length,
		create: async ({ data }: any) => {
			const now = new Date();
			const row = { ...defaults(), ...(key === "id" ? { id: newId() } : {}), createdAt: now, updatedAt: now, ...data };
			tables[name].push(row);
			return { ...row };
		},
		update: async ({ where, data }: any) => {
			const r = tables[name].find((x) => matches(x, where));
			if (!r) throw new Error("not found");
			apply(r, data);
			return { ...r };
		},
		updateMany: async ({ where, data }: any) => {
			const rows = tables[name].filter((x) => matches(x, where));
			rows.forEach((r) => apply(r, data));
			return { count: rows.length };
		},
		upsert: async ({ where, create, update }: any) => {
			const r = tables[name].find((x) => matches(x, where));
			if (r) {
				apply(r, update);
				return { ...r };
			}
			const row = { ...defaults(), ...create, updatedAt: new Date() };
			tables[name].push(row);
			return { ...row };
		},
		delete: async ({ where }: any) => {
			const i = tables[name].findIndex((x) => matches(x, where));
			const [r] = tables[name].splice(i, 1);
			if (name === "redTeamTarget") tables.redTeamRun = tables.redTeamRun.filter((x) => x.targetId !== r.id);
			return r;
		},
	});
	const db = {
		redTeamSettings: model("redTeamSettings", () => ({ enabled: false, killedAt: null, killedByUserId: null, updatedByUserId: null }), "organisationId"),
		redTeamTarget: model("redTeamTarget", () => ({ verifiedMethod: null, verifiedAt: null, lastCheckedAt: null, lastCheckResult: null, createdByUserId: null })),
		redTeamRun: model("redTeamRun", () => ({
			status: "pending",
			mode: "standard",
			scenarioIds: [],
			steps: [],
			reports: [],
			results: [],
			summary: {},
			score: null,
			adaptiveCalls: 0,
			claimedAt: null,
			finishedAt: null,
			stoppedByUserId: null,
			stopReason: "",
			kind: "attack",
			validation: {},
		})),
		virtualPatchVerification: model("virtualPatchVerification", () => ({ reason: "", detail: {} })),
		virtualPatchDraft: model("virtualPatchDraft"),
		databaseConfig: model("databaseConfig"),
	};
	return { db, tables, reset: () => Object.keys(tables).forEach((k) => (tables[k] = [])) };
}
