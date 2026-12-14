// SHIELD: agent authorization — an in-memory stand-in for the Prisma models
// the feature reads and writes, so enforcement, elevation, the kill switch and
// reviews run end to end in a test without a database. Supports the query
// shapes the feature uses: equality, in, not, gt/gte/lt/lte, OR, the compound
// unique keys, and the agent relation.

type Row = Record<string, any>;
type Where = Record<string, any>;

let counter = 0;
const newId = (prefix: string) => `${prefix}_${(++counter).toString(36).padStart(6, "0")}`;

const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
const cmp = (a: any, b: any) => (a instanceof Date ? a.getTime() : a) - (b instanceof Date ? b.getTime() : b);

function matchValue(value: any, cond: any): boolean {
	if (cond === null) return value === null || value === undefined;
	if (cond instanceof Date || typeof cond !== "object" || Array.isArray(cond)) return same(value, cond);
	for (const [op, arg] of Object.entries(cond)) {
		if (op === "in" && !(arg as unknown[]).some((x) => same(value, x))) return false;
		if (op === "notIn" && (arg as unknown[]).some((x) => same(value, x))) return false;
		if (op === "not" && matchValue(value, arg)) return false;
		if (op === "equals" && !(typeof value === "string" && typeof arg === "string" ? (cond.mode === "insensitive" ? value.toLowerCase() === arg.toLowerCase() : value === arg) : same(value, arg))) return false;
		if (op === "gt" && !(value !== null && value !== undefined && cmp(value, arg) > 0)) return false;
		if (op === "gte" && !(value !== null && value !== undefined && cmp(value, arg) >= 0)) return false;
		if (op === "lt" && !(value !== null && value !== undefined && cmp(value, arg) < 0)) return false;
		if (op === "lte" && !(value !== null && value !== undefined && cmp(value, arg) <= 0)) return false;
	}
	return true;
}

export function createFakeDb(seed: Record<string, Row[]> = {}) {
	const tables: Record<string, Row[]> = {};
	const table = (name: string) => (tables[name] ??= []);
	for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((r) => ({ ...r }));

	const relation = (name: string, row: Row, key: string): Row | null => {
		if (key === "agent") return table("agentIdentity").find((a) => a.id === row.agentId) ?? null;
		if (key === "authorizationProfile") return table("agentAuthorizationProfile").find((p) => p.agentId === row.id) ?? null;
		if (key === "project") return table("project").find((p) => p.id === row.projectId) ?? null;
		if (key === "user") return table("user").find((u) => u.id === row.userId) ?? null;
		if (key === "mandate") return table("agentMandate").find((d) => d.id === row.mandateId) ?? null;
		return null;
	};

	function matches(name: string, row: Row, where: Where = {}): boolean {
		for (const [key, cond] of Object.entries(where)) {
			if (cond === undefined) continue;
			if (key === "OR") {
				if (!(cond as Where[]).some((w) => matches(name, row, w))) return false;
				continue;
			}
			if (["agent", "authorizationProfile", "project"].includes(key) && cond && typeof cond === "object" && !(cond instanceof Date)) {
				const related = relation(name, row, key);
				if (!related || !matches(key, related, cond)) return false;
				continue;
			}
			if (!matchValue(row[key], cond)) return false;
		}
		return true;
	}

	function shape(name: string, row: Row | null | undefined, args: Row = {}): Row | null {
		if (!row) return null;
		const out: Row = { ...row };
		const nested = { ...(args.include ?? {}), ...(args.select ?? {}) };
		for (const key of ["agent", "authorizationProfile", "project", "user", "mandate"]) {
			if (nested[key]) {
				const related = relation(name, row, key);
				out[key] = related ? shape(key === "agent" ? "agentIdentity" : key === "mandate" ? "agentMandate" : key, related, typeof nested[key] === "object" ? nested[key] : {}) : null;
			}
		}
		if (nested._count) {
			out._count = {
				grants: table("agentGrant").filter((g) => g.agentId === row.id).length,
				dataAuthorizations: table("dataAuthorization").filter((d) => d.agentId === row.id).length,
			};
		}
		return out;
	}

	const uniqueWhere = (where: Where): Where => {
		if (where.agentId_resourceKind_resourceId) return where.agentId_resourceKind_resourceId;
		if (where.organisationId_userId) return where.organisationId_userId;
		if (where.databaseConfigId_assetKey) return where.databaseConfigId_assetKey;
		if (where.databaseConfigId_keyId) return where.databaseConfigId_keyId;
		return where;
	};

	// Prisma's atomic number operations ({ increment: n }) on update.
	const apply = (row: Row, data: Row) => {
		for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) && "increment" in v ? (row[k] ?? 0) + (v as Row).increment : v;
	};

	const model = (name: string) => ({
		findFirst: jest.fn(async (args: Row = {}) => shape(name, table(name).find((r) => matches(name, r, args.where)), args)),
		findUnique: jest.fn(async (args: Row = {}) => shape(name, table(name).find((r) => matches(name, r, uniqueWhere(args.where ?? {}))), args)),
		findMany: jest.fn(async (args: Row = {}) => {
			let rows = table(name).filter((r) => matches(name, r, args.where));
			if (args.orderBy && !Array.isArray(args.orderBy)) {
				const [[k, dir]] = Object.entries(args.orderBy) as [string, string][];
				rows = [...rows].sort((a, b) => (dir === "desc" ? -1 : 1) * cmp(a[k] ?? 0, b[k] ?? 0));
			}
			// SHIELD: inbound agents — several sort keys ([{ checkedAt: "desc" }, { id: "desc" }]) and pages.
			if (Array.isArray(args.orderBy)) {
				const keys = (args.orderBy as Row[]).flatMap((o) => Object.entries(o)) as [string, string][];
				const order = (a: any, b: any) => (typeof a === "string" || typeof b === "string" ? String(a ?? "").localeCompare(String(b ?? "")) : cmp(a ?? 0, b ?? 0));
				rows = [...rows].sort((a, b) => {
					for (const [k, dir] of keys) {
						const c = order(a[k], b[k]);
						if (c) return dir === "desc" ? -c : c;
					}
					return 0;
				});
			}
			if (args.skip) rows = rows.slice(args.skip);
			if (args.take) rows = rows.slice(0, args.take);
			return rows.map((r) => shape(name, r, args));
		}),
		count: jest.fn(async (args: Row = {}) => table(name).filter((r) => matches(name, r, args.where)).length),
		create: jest.fn(async (args: Row) => {
			const row = { id: newId(name), createdAt: new Date(), updatedAt: new Date(), ...args.data };
			table(name).push(row);
			return shape(name, row, args);
		}),
		createMany: jest.fn(async (args: Row) => {
			const rows = (args.data as Row[]).map((data) => ({ id: newId(name), createdAt: new Date(), ...data }));
			table(name).push(...rows);
			return { count: rows.length };
		}),
		update: jest.fn(async (args: Row) => {
			const row = table(name).find((r) => matches(name, r, uniqueWhere(args.where)));
			if (!row) throw Object.assign(new Error("not found"), { code: "P2025" });
			apply(row, { ...args.data, updatedAt: new Date() });
			return shape(name, row, args);
		}),
		updateMany: jest.fn(async (args: Row) => {
			const rows = table(name).filter((r) => matches(name, r, args.where));
			for (const r of rows) apply(r, args.data);
			return { count: rows.length };
		}),
		deleteMany: jest.fn(async (args: Row = {}) => {
			const keep = table(name).filter((r) => !matches(name, r, args.where));
			const count = table(name).length - keep.length;
			tables[name] = keep;
			return { count };
		}),
		upsert: jest.fn(async (args: Row) => {
			const row = table(name).find((r) => matches(name, r, uniqueWhere(args.where)));
			if (row) {
				Object.assign(row, args.update);
				return row;
			}
			const created = { id: newId(name), createdAt: new Date(), updatedAt: new Date(), ...args.create };
			table(name).push(created);
			return created;
		}),
		aggregate: jest.fn(async (args: Row) => {
			const rows = table(name).filter((r) => matches(name, r, args.where));
			const sum: Row = {};
			for (const key of Object.keys(args._sum ?? {})) sum[key] = rows.length ? rows.reduce((n, r) => n + (r[key] ?? 0), 0) : null;
			return { _sum: sum };
		}),
		groupBy: jest.fn(async (args: Row) => {
			const rows = table(name).filter((r) => matches(name, r, args.where));
			const groups = new Map<string, Row>();
			for (const r of rows) {
				const key = (args.by as string[]).map((k) => r[k]).join("\u0000");
				const g = groups.get(key) ?? { ...Object.fromEntries((args.by as string[]).map((k) => [k, r[k]])), _count: { _all: 0 } };
				g._count._all += 1;
				// SHIELD: inbound agents — the latest value of a field per group.
				for (const k of Object.keys(args._max ?? {})) {
					g._max ??= {};
					if (g._max[k] === undefined || cmp(r[k], g._max[k]) > 0) g._max[k] = r[k];
				}
				groups.set(key, g);
			}
			const out = Array.from(groups.values());
			return args.take ? out.slice(0, args.take) : out;
		}),
	});

	const names = [
		"agentIdentity",
		"agentGrant",
		"toolResource",
		"dataAuthorization",
		"agentAuthorizationProfile",
		"agentAuthorizationDecision",
		"agentElevationRequest",
		"agentAccessReview",
		"databaseConfig",
		"organisationUser",
		"user",
		"role",
		"project",
		// The gateway's approval gate (Copilot integration): empty unless a test adds rules.
		"gatewayApprovalRule",
		"gatewayApproval",
		// Agent identity coverage: SCIM records (deactivated owners) and inventory owners.
		"scimUser",
		"aiInventoryRecord",
		// Shield Protect: the mode, action policies, the action ledger and its reservations.
		"gatewayProtectSettings",
		"agentActionPolicy",
		"gatewayAction",
		"gatewayActionReservation",
		// Agent mandates: people's authority to pay, the payments under it, and the signing keys proofs name.
		"agentMandate",
		"agentMandatePayment",
		"attestationKey",
		"retiredAttestationKey",
		// Inbound agents: the receiver policy and the inbound decision log.
		"inboundAgentPolicy",
		"inboundAgentDecision",
		// Agent passports: the passports issued, and who runs the agent (the organisation and its verified domains).
		"agentPassport",
		"organisation",
		"organisationSsoDomain",
		// The gateway's OAuth tokens: a signed-in person's consent makes a passport's act "delegated".
		"agentOAuthToken",
		// Agent request signing: the signer name and the agents' public keys.
		"agentSigner",
		"agentSigningKey",
		// Agent Blueprints: each agent's approved design, by version.
		"agentBlueprint",
		// Agent model keys: keys agents call AI providers with through Edge.
		"agentModelKey",
		// The kill switch's signed record.
		"agentKillRecord",
	];
	const db: Record<string, any> = Object.fromEntries(names.map((n) => [n, model(n)]));
	db.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(db));
	// The agent's advisory lock (lock.ts): recorded, so a test can see it was taken.
	db.$executeRaw = jest.fn(async () => 0);
	return { db, tables, table };
}
