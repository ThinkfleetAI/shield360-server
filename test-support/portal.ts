// SHIELD: customer portal — an in-memory stand-in for the Prisma models the
// portal uses, so route tests run the real scoping (every WHERE the code
// writes is evaluated, relations included) without a database.
//
// Supports what lib/portal/** calls: findUnique/findFirst/findMany (where with
// equality, null, in, notIn, not, nested relation filters; include; select;
// orderBy; take), create (with nested messages.create), update (with
// increment), updateMany, count and $transaction([...]).

type Row = Record<string, any>;
type Relation = { model: string; local: string; foreign: string; many?: boolean };

const RELATIONS: Record<string, Record<string, Relation>> = {
	portalSession: { user: { model: "portalUser", local: "userId", foreign: "id" } },
	portalLoginToken: { user: { model: "portalUser", local: "userId", foreign: "id" } },
	portalUser: { customer: { model: "portalCustomer", local: "customerId", foreign: "id" } },
	portalDeployment: {
		issuedLicenses: { model: "issuedLicense", local: "id", foreign: "portalDeploymentId", many: true },
		customer: { model: "portalCustomer", local: "customerId", foreign: "id" },
	},
	supportTicket: {
		deployment: { model: "portalDeployment", local: "deploymentId", foreign: "id" },
		createdBy: { model: "portalUser", local: "createdByPortalUserId", foreign: "id" },
		customer: { model: "portalCustomer", local: "customerId", foreign: "id" },
		messages: { model: "supportMessage", local: "id", foreign: "ticketId", many: true },
	},
	supportMessage: { portalUser: { model: "portalUser", local: "portalUserId", foreign: "id" } },
	// SHIELD: usage reporting.
	portalUsageKey: { deployment: { model: "portalDeployment", local: "portalDeploymentId", foreign: "id" } },
	portalUsageReport: { deployment: { model: "portalDeployment", local: "portalDeploymentId", foreign: "id" } },
};

const DEFAULTS: Record<string, () => Row> = {
	portalCustomer: () => ({ status: "active", notes: null }),
	portalEntitlement: () => ({ supersededAt: null, registryAccess: false, features: [], maxCollectors: null }),
	portalUser: () => ({ role: "member", status: "invited", name: null, passwordHash: null, lastLoginAt: null, failedLogins: 0, lockedUntil: null }),
	portalLoginToken: () => ({ usedAt: null, createdIp: null }),
	portalSession: () => ({ revokedAt: null, ip: null, userAgent: null, lastSeenAt: new Date() }),
	portalDeployment: () => ({ archivedAt: null, environment: "production" }),
	issuedLicense: () => ({ revokedAt: null, revokedByUserId: null, revokeReason: null, modules: null, note: null, portalCustomerId: null, portalDeploymentId: null }),
	supportTicket: () => ({ status: "open", priority: "normal", category: "question", deploymentId: null, createdByPortalUserId: null, assignedToUserId: null, resolvedAt: null }),
	supportMessage: () => ({ internal: false, portalUserId: null, staffUserId: null }),
	portalAccessRequest: () => ({ status: "pending", message: null, customerId: null, decidedByUserId: null, decidedAt: null, createdIp: null }),
	user: () => ({}),
	// SHIELD: portal SSO.
	portalSsoConfig: () => ({
		protocol: "saml",
		enabled: false,
		enforced: false,
		breakGlassUserId: null,
		jitProvisioning: false,
		samlIdpEntityId: null,
		samlIdpSsoUrl: null,
		samlIdpCertificates: [],
		samlEmailAttribute: "email",
		samlNameAttribute: "name",
		oidcIssuer: null,
		oidcClientId: null,
		oidcClientSecret: null,
		oidcScopes: "openid email profile",
		updatedByUserId: null,
	}),
	portalSsoDomain: () => ({ verifiedAt: null, createdByUserId: null }),
	portalSsoRequest: () => ({ value: null, nonce: null, codeVerifier: null, returnTo: null }),
	portalSsoAssertion: () => ({}),
	// SHIELD: usage reporting.
	portalUsageKey: () => ({ pinnedAt: new Date() }),
	portalUsageReport: () => ({}),
};

/** Unique fields; "a+b" is a compound unique. */
const UNIQUE: Record<string, string[]> = {
	portalUser: ["email"],
	portalCustomer: ["slug"],
	portalSession: ["tokenHash"],
	portalLoginToken: ["tokenHash"],
	issuedLicense: ["licenseId"],
	portalSsoConfig: ["customerId"],
	portalSsoDomain: ["domain"],
	portalSsoRequest: ["id"],
	portalSsoAssertion: ["customerId+assertionId"],
	// SHIELD: usage reporting.
	portalUsageKey: ["portalDeploymentId"],
	portalUsageReport: ["portalDeploymentId+month"],
};

export class FakeUniqueError extends Error {
	code = "P2002";
}

export function createPortalDb() {
	const tables: Record<string, Row[]> = Object.fromEntries(Object.keys(DEFAULTS).map((name) => [name, []]));
	let seq = 0;
	let ticketNumber = 1000;
	const nextId = (model: string) => `${model.slice(0, 2)}${String(++seq).padStart(6, "0")}x`;

	const related = (model: string, row: Row, name: string): Row | Row[] | null => {
		const rel = RELATIONS[model]?.[name];
		if (!rel) return undefined as never;
		const rows = tables[rel.model].filter((other) => other[rel.foreign] === row[rel.local] && row[rel.local] !== null && row[rel.local] !== undefined);
		return rel.many ? rows : rows[0] ?? null;
	};

	const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);

	function matches(model: string, row: Row, where: Row = {}): boolean {
		return Object.entries(where).every(([key, condition]) => {
			if (key === "OR") return (condition as Row[]).some((w) => matches(model, row, w));
			if (key === "AND") return (condition as Row[]).every((w) => matches(model, row, w));
			const rel = RELATIONS[model]?.[key];
			if (rel && !rel.many) {
				const other = related(model, row, key) as Row | null;
				return other ? matches(rel.model, other, condition as Row) : false;
			}
			const value = row[key];
			if (condition === null) return value === null || value === undefined;
			if (condition instanceof Date || typeof condition !== "object") return same(value, condition);
			const c = condition as Row;
			if ("gt" in c && !(value > c.gt)) return false;
			if ("lt" in c && !(value < c.lt)) return false;
			if ("in" in c && !(c.in as unknown[]).some((v) => same(v, value))) return false;
			if ("notIn" in c && (c.notIn as unknown[]).some((v) => same(v, value))) return false;
			if ("not" in c) {
				if (c.not === null ? value === null || value === undefined : same(value, c.not)) return false;
			}
			return true;
		});
	}

	function shape(model: string, row: Row, args: Row = {}): Row {
		if (args.select) return Object.fromEntries(Object.keys(args.select).filter((k) => args.select[k]).map((k) => [k, row[k]]));
		const out: Row = { ...row };
		for (const [name, spec] of Object.entries((args.include || {}) as Row)) {
			if (!spec) continue;
			const rel = RELATIONS[model][name];
			const value = related(model, row, name);
			const nested = spec === true ? {} : (spec as Row);
			if (rel.many) out[name] = query(rel.model, (value as Row[]).filter((r) => matches(rel.model, r, nested.where)), nested);
			else out[name] = value ? shape(rel.model, value as Row, nested) : null;
		}
		return out;
	}

	function query(model: string, rows: Row[], args: Row = {}): Row[] {
		let result = [...rows];
		if (args.orderBy) {
			const [[field, dir]] = Object.entries(args.orderBy as Row);
			result.sort((a, b) => {
				const x = a[field] instanceof Date ? a[field].getTime() : a[field];
				const y = b[field] instanceof Date ? b[field].getTime() : b[field];
				return (x < y ? -1 : x > y ? 1 : 0) * (dir === "desc" ? -1 : 1);
			});
		}
		if (typeof args.take === "number") result = result.slice(0, args.take);
		return result.map((row) => shape(model, row, args));
	}

	function checkUnique(model: string, row: Row, self?: Row) {
		for (const field of UNIQUE[model] || []) {
			const fields = field.split("+");
			if (tables[model].some((other) => other !== self && fields.every((f) => other[f] === row[f]))) throw new FakeUniqueError(`unique ${model}.${field}`);
		}
	}

	function applyData(row: Row, data: Row) {
		for (const [key, value] of Object.entries(data)) {
			if (value && typeof value === "object" && !(value instanceof Date) && !Array.isArray(value) && "increment" in value) row[key] = (row[key] || 0) + (value.increment as number);
			else if (value !== undefined) row[key] = value;
		}
		row.updatedAt = new Date();
	}

	function delegate(model: string) {
		return {
			findUnique: async (args: Row) => {
				const row = tables[model].find((r) => matches(model, r, args.where));
				return row ? shape(model, row, args) : null;
			},
			findUniqueOrThrow: async (args: Row) => {
				const row = tables[model].find((r) => matches(model, r, args.where));
				if (!row) throw new Error("not found");
				return shape(model, row, args);
			},
			findFirst: async (args: Row = {}) => query(model, tables[model].filter((r) => matches(model, r, args.where)), { ...args, take: 1 })[0] ?? null,
			findMany: async (args: Row = {}) => query(model, tables[model].filter((r) => matches(model, r, args.where)), args),
			count: async (args: Row = {}) => tables[model].filter((r) => matches(model, r, args.where)).length,
			create: async (args: Row) => {
				const { messages, ...data } = args.data as Row;
				const now = new Date();
				const row: Row = { id: nextId(model), createdAt: now, updatedAt: now, ...DEFAULTS[model](), ...data };
				if (model === "supportTicket" && row.number === undefined) row.number = ++ticketNumber;
				checkUnique(model, row);
				tables[model].push(row);
				if (messages?.create) {
					const list = Array.isArray(messages.create) ? messages.create : [messages.create];
					for (const message of list) tables.supportMessage.push({ id: nextId("supportMessage"), createdAt: new Date(now.getTime() + tables.supportMessage.length), ...DEFAULTS.supportMessage(), ...message, ticketId: row.id });
				}
				return shape(model, row, args);
			},
			update: async (args: Row) => {
				const row = tables[model].find((r) => matches(model, r, args.where));
				if (!row) throw new Error(`no ${model} to update`);
				const next = { ...row };
				applyData(next, args.data);
				checkUnique(model, next, row);
				applyData(row, args.data);
				return shape(model, row, args);
			},
			updateMany: async (args: Row) => {
				const rows = tables[model].filter((r) => matches(model, r, args.where));
				rows.forEach((row) => applyData(row, args.data));
				return { count: rows.length };
			},
			deleteMany: async (args: Row = {}) => {
				const keep = tables[model].filter((r) => !matches(model, r, args.where));
				const count = tables[model].length - keep.length;
				tables[model].splice(0, tables[model].length, ...keep);
				return { count };
			},
			delete: async (args: Row) => {
				const index = tables[model].findIndex((r) => matches(model, r, args.where));
				if (index < 0) throw new Error(`no ${model} to delete`);
				return tables[model].splice(index, 1)[0];
			},
		};
	}

	const client: Row = Object.fromEntries(Object.keys(DEFAULTS).map((model) => [model, delegate(model)]));
	client.$transaction = async (operations: Promise<unknown>[]) => Promise.all(operations);
	return { client, tables, reset: () => Object.values(tables).forEach((rows) => rows.splice(0)) };
}

// ------------------------------------------------------------------ seeding

export const PORTAL_TEST_HOST = "portal.shield360.test";
export const SAAS_TEST_HOST = "app.shield360.test";
const DAY_MS = 24 * 60 * 60 * 1000;

type Db = ReturnType<typeof createPortalDb>;

export function seedCustomer(db: Db, overrides: Row = {}): Row {
	const now = new Date();
	const n = db.tables.portalCustomer.length + 1;
	const row = { id: `cust${n}`, name: `Customer ${n}`, slug: `customer-${n}`, status: "active", notes: null, createdByUserId: "u-admin", createdAt: now, updatedAt: now, ...overrides };
	db.tables.portalCustomer.push(row);
	return row;
}

export function seedEntitlement(db: Db, customerId: string, overrides: Row = {}): Row {
	const now = Date.now();
	const row = {
		id: `ent${db.tables.portalEntitlement.length + 1}`,
		customerId,
		modules: [{ id: "compliance" }, { id: "finance", seats: 40 }],
		seats: 100,
		startsAt: new Date(now - DAY_MS),
		endsAt: new Date(now + 200 * DAY_MS),
		maxDeployments: 2,
		maxCollectors: null,
		features: ["extension", "sso"],
		registryAccess: true,
		supersededAt: null,
		createdByUserId: "u-admin",
		createdAt: new Date(now - DAY_MS),
		updatedAt: new Date(now - DAY_MS),
		...overrides,
	};
	db.tables.portalEntitlement.push(row);
	return row;
}

export function seedPortalUser(db: Db, customerId: string, overrides: Row = {}): Row {
	const now = new Date();
	const n = db.tables.portalUser.length + 1;
	const row = {
		id: `pu${n}`,
		customerId,
		email: `person${n}@customer.test`,
		name: null,
		role: "owner",
		passwordHash: null,
		status: "active",
		lastLoginAt: null,
		failedLogins: 0,
		lockedUntil: null,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
	db.tables.portalUser.push(row);
	return row;
}

/** A request to a portal route, on the portal host unless `host` says otherwise. */
export function portalRequest(
	path: string,
	init: { method?: string; body?: unknown; rawBody?: string; cookie?: string | null; host?: string; headers?: Record<string, string> } = {}
): Request {
	const host = init.host || PORTAL_TEST_HOST;
	const headers: Record<string, string> = { host, origin: `https://${host}`, "user-agent": "jest", ...(init.headers || {}) };
	if (init.cookie) headers.cookie = init.cookie;
	let body: string | undefined;
	if (init.rawBody !== undefined) body = init.rawBody;
	else if (init.body !== undefined) body = JSON.stringify(init.body);
	if (body !== undefined) headers["content-type"] = "application/json";
	return new Request(`https://${host}${path}`, { method: init.method || (body !== undefined ? "POST" : "GET"), headers, body });
}

/** The cookie pair ("shield360_portal=…") a Set-Cookie header carries. */
export const cookieFrom = (response: Response) => (response.headers.get("set-cookie") || "").split(";")[0];
