// An in-memory stand-in for the Prisma models the alerts code uses, with just
// enough of Prisma's query language (equality, null, in, not, lt/lte/gt/gte,
// has, OR, compound unique keys, increments, unique constraints) that the
// alerts tests exercise the real WHERE clauses rather than a mock's say-so.
//
// A .js file so jest's testMatch (**/__tests__/**/*.{ts,tsx}) does not treat
// it as a suite.

let seq = 0;
const newId = (prefix) => `${prefix}${String(++seq).padStart(6, "0")}`;

function cmp(a, b) {
	const x = a instanceof Date ? a.getTime() : a;
	const y = b instanceof Date ? b.getTime() : b;
	return x < y ? -1 : x > y ? 1 : 0;
}

function matchValue(value, cond) {
	if (cond === null) return value === null || value === undefined;
	if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
	if (cond && typeof cond === "object" && !Array.isArray(cond)) {
		// A JSON column filtered by path: { path: ["a", "b"], equals: x }.
		if (Array.isArray(cond.path)) {
			const inner = cond.path.reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), value);
			return "equals" in cond ? matchValue(inner, cond.equals) : true;
		}
		if ("in" in cond && !cond.in.includes(value)) return false;
		if ("not" in cond) {
			if (cond.not === null ? value === null || value === undefined : matchValue(value, cond.not)) return false;
		}
		if ("lt" in cond && !(value !== null && value !== undefined && cmp(value, cond.lt) < 0)) return false;
		if ("lte" in cond && !(value !== null && value !== undefined && cmp(value, cond.lte) <= 0)) return false;
		if ("gt" in cond && !(value !== null && value !== undefined && cmp(value, cond.gt) > 0)) return false;
		if ("gte" in cond && !(value !== null && value !== undefined && cmp(value, cond.gte) >= 0)) return false;
		if ("has" in cond && !(Array.isArray(value) && value.includes(cond.has))) return false;
		// SHIELD: email connectors — campaign keys are matched by prefix.
		if ("startsWith" in cond && !(typeof value === "string" && value.startsWith(cond.startsWith))) return false;
		if ("equals" in cond && !matchValue(value, cond.equals)) return false;
		return true;
	}
	return value === cond;
}

function matches(row, where = {}) {
	for (const [key, cond] of Object.entries(where || {})) {
		if (cond === undefined) continue;
		if (key === "OR") {
			if (!cond.some((w) => matches(row, w))) return false;
			continue;
		}
		if (key === "AND") {
			if (!cond.every((w) => matches(row, w))) return false;
			continue;
		}
		if (key === "NOT") {
			if (matches(row, cond)) return false;
			continue;
		}
		// Compound unique: organisationId_openKey: { organisationId, openKey }
		if (key.includes("_") && cond && typeof cond === "object" && !Array.isArray(cond) && Object.keys(cond).every((k) => key.split("_").includes(k))) {
			if (!matches(row, cond)) return false;
			continue;
		}
		if (!matchValue(row[key], cond)) return false;
	}
	return true;
}

function applyData(row, data) {
	for (const [key, value] of Object.entries(data)) {
		if (value === undefined) continue;
		if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)) {
			if ("increment" in value) {
				// SHIELD: BigInt columns (uptime) increment as BigInt.
				const zero = typeof value.increment === "bigint" ? BigInt(0) : 0;
				row[key] = (row[key] ?? zero) + value.increment;
				continue;
			}
			if ("set" in value) {
				row[key] = value.set;
				continue;
			}
		}
		row[key] = value;
	}
	return row;
}

function pick(row, select) {
	if (!select) return { ...row };
	const out = {};
	for (const [key, on] of Object.entries(select)) if (on) out[key] = row[key];
	return out;
}

function uniqueError() {
	const err = new Error("Unique constraint failed");
	err.code = "P2002";
	return err;
}

function model(name, { defaults = () => ({}), unique = [], prefix = "c", relations = {} } = {}) {
	const rows = [];
	const violates = (candidate, self) =>
		unique.some((fields) => {
			if (fields.some((f) => candidate[f] === null || candidate[f] === undefined)) return false;
			return rows.some((r) => r !== self && fields.every((f) => r[f] === candidate[f]));
		});
	const withIncludes = (row, include) => {
		const out = { ...row };
		for (const [rel, spec] of Object.entries(include || {})) {
			const loader = relations[rel];
			if (!loader) continue;
			const value = loader(row);
			if (Array.isArray(value)) out[rel] = value.map((v) => (spec && spec.select ? pick(v, spec.select) : { ...v }));
			else out[rel] = value ? { ...value } : null;
		}
		return out;
	};
	const sortRows = (list, orderBy) => {
		const orders = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
		return [...list].sort((a, b) => {
			for (const order of orders) {
				const [key, dir] = Object.entries(order)[0];
				const direction = typeof dir === "object" ? dir.sort : dir;
				const nullsFirst = typeof dir === "object" && dir.nulls === "first";
				const av = a[key];
				const bv = b[key];
				if ((av === null || av === undefined) !== (bv === null || bv === undefined)) {
					return (av === null || av === undefined) === nullsFirst ? -1 : 1;
				}
				const c = cmp(av, bv);
				if (c) return direction === "desc" ? -c : c;
			}
			return 0;
		});
	};
	// SHIELD: incidents — a select that names a relation ({ user: { select: { email: true } } }) resolves it.
	const selectRow = (row, select) => {
		const out = pick(row, select);
		for (const [key, spec] of Object.entries(select || {})) {
			if (spec && typeof spec === "object" && relations[key]) {
				const value = relations[key](row);
				out[key] = Array.isArray(value) ? value.map((v) => (spec.select ? pick(v, spec.select) : { ...v })) : value ? (spec.select ? pick(value, spec.select) : { ...value }) : null;
			}
		}
		return out;
	};
	const api = {
		rows,
		name,
		async findUnique({ where, select, include }) {
			const row = rows.find((r) => matches(r, where));
			return row ? (select ? selectRow(row, select) : withIncludes(row, include)) : null;
		},
		async findFirst({ where, select, include, orderBy } = {}) {
			const row = sortRows(rows.filter((r) => matches(r, where)), orderBy)[0];
			return row ? (select ? selectRow(row, select) : withIncludes(row, include)) : null;
		},
		async findMany({ where, select, include, orderBy, take, cursor, skip } = {}) {
			let list = sortRows(rows.filter((r) => matches(r, where)), orderBy);
			if (cursor) {
				const index = list.findIndex((r) => matches(r, cursor));
				list = index >= 0 ? list.slice(index) : [];
			}
			if (skip) list = list.slice(skip);
			if (take !== undefined) list = list.slice(0, take);
			return list.map((r) => (select ? selectRow(r, select) : withIncludes(r, include)));
		},
		// SHIELD: incidents and uptime — groupBy with _count._all and _sum.
		async groupBy({ by, where, _count, _sum } = {}) {
			const groups = new Map();
			for (const row of rows.filter((r) => matches(r, where))) {
				const key = by.map((k) => String(row[k])).join("\u0000");
				const g = groups.get(key) || { ...Object.fromEntries(by.map((k) => [k, row[k]])), ...(_count ? { _count: { _all: 0 } } : {}), ...(_sum ? { _sum: Object.fromEntries(Object.keys(_sum).map((k) => [k, 0])) } : {}) };
				if (_count) g._count._all += 1;
				if (_sum) for (const k of Object.keys(_sum)) g._sum[k] += Number(row[k] || 0);
				groups.set(key, g);
			}
			return Array.from(groups.values());
		},
		async count({ where } = {}) {
			return rows.filter((r) => matches(r, where)).length;
		},
		async create({ data, select }) {
			const row = { id: data.id || newId(prefix), ...defaults(), ...data };
			if (violates(row)) throw uniqueError();
			rows.push(row);
			return select ? pick(row, select) : { ...row };
		},
		async createMany({ data, skipDuplicates }) {
			let count = 0;
			for (const item of data) {
				const row = { id: newId(prefix), ...defaults(), ...item };
				if (violates(row)) {
					if (skipDuplicates) continue;
					throw uniqueError();
				}
				rows.push(row);
				count += 1;
			}
			return { count };
		},
		async upsert({ where, create, update, select }) {
			const existing = rows.find((r) => matches(r, where));
			if (existing) return api.update({ where: { id: existing.id }, data: update, select });
			return api.create({ data: create, select });
		},
		async update({ where, data, select }) {
			const row = rows.find((r) => matches(r, where));
			if (!row) {
				const err = new Error("Record to update not found.");
				err.code = "P2025";
				throw err;
			}
			const next = applyData({ ...row }, data);
			if (violates(next, row)) throw uniqueError();
			Object.assign(row, next, { updatedAt: new Date() });
			return select ? pick(row, select) : { ...row };
		},
		async updateMany({ where, data }) {
			let count = 0;
			for (const row of rows.filter((r) => matches(r, where))) {
				const next = applyData({ ...row }, data);
				if (violates(next, row)) throw uniqueError();
				Object.assign(row, next);
				count += 1;
			}
			return { count };
		},
		// SHIELD: email connectors — delete one row by its unique key.
		async delete({ where }) {
			const row = rows.find((r) => matches(r, where));
			if (!row) {
				const err = new Error("Record to delete does not exist.");
				err.code = "P2025";
				throw err;
			}
			rows.splice(rows.indexOf(row), 1);
			return { ...row };
		},
		async deleteMany({ where } = {}) {
			const doomed = rows.filter((r) => matches(r, where));
			for (const row of doomed) rows.splice(rows.indexOf(row), 1);
			return { count: doomed.length };
		},
	};
	return api;
}

function createAlertsDb() {
	const db = {};
	db.alertEvent = model("alertEvent", {
		prefix: "evt",
		unique: [["organisationId", "openKey"]],
		defaults: () => ({
			projectId: null,
			databaseConfigId: null,
			ruleId: null,
			body: null,
			link: null,
			openKey: null,
			attributes: {},
			status: "firing",
			value: null,
			occurrences: 1,
			notifications: 0,
			firedAt: new Date(),
			lastSeenAt: new Date(),
			resolvedAt: null,
			acknowledgedAt: null,
			acknowledgedByUserId: null,
			acknowledgedByEmail: null,
			// SHIELD: alert silences.
			acknowledgedUntil: null,
			acknowledgedSticky: false,
			snoozedUntil: null,
			snoozedByUserId: null,
			snoozedByEmail: null,
			maintenanceWindowId: null,
			flapping: false,
			escalatedAt: null,
			lastEscalatedAt: null,
		}),
		relations: { deliveries: (row) => db.alertDelivery.rows.filter((d) => d.alertEventId === row.id) },
	});
	db.alertRule = model("alertRule", {
		prefix: "rul",
		defaults: () => ({
			databaseConfigId: null,
			params: {},
			severity: "warning",
			enabled: true,
			channelIds: [],
			cooldownMinutes: 60,
			quietHours: null,
			lastEvaluatedAt: null,
			lastValue: null,
			lastError: null,
			lastNotifiedAt: null,
			state: {},
			// SHIELD: hysteresis, flap detection and escalation.
			fireAfter: 1,
			resolveAfter: 1,
			breachStreak: 0,
			clearStreak: 0,
			flapThreshold: null,
			flapWindowMinutes: 60,
			transitions: [],
			flapping: false,
			flappingSince: null,
			escalateAfterMinutes: null,
			escalationChannelIds: [],
			escalationRepeatMinutes: null,
			createdByUserId: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		}),
	});
	db.alertChannel = model("alertChannel", {
		prefix: "chn",
		defaults: () => ({
			enabled: true,
			config: {},
			secret: null,
			secretHint: null,
			lastTestedAt: null,
			lastTestOk: null,
			lastTestError: null,
			createdByUserId: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		}),
	});
	db.alertChatConnection = model("alertChatConnection", {
		prefix: "acc",
		unique: [["organisationId", "provider", "externalId"]],
		defaults: () => ({ botUserId: null, installedByUserId: null, createdAt: new Date(), updatedAt: new Date() }),
	});
	db.alertConnectCode = model("alertConnectCode", {
		prefix: "acd",
		unique: [["codeHash"]],
		defaults: () => ({ createdByUserId: null, createdAt: new Date() }),
	});
	db.alertDelivery = model("alertDelivery", {
		prefix: "dlv",
		unique: [["alertEventId", "channelId", "action", "sequence"]],
		defaults: () => ({
			ruleId: null,
			action: "fire",
			sequence: 1,
			status: "pending",
			attempts: 0,
			nextAttemptAt: new Date(),
			lockedUntil: null,
			responseStatus: null,
			lastError: null,
			sentAt: null,
			createdAt: new Date(),
		}),
		relations: {
			channel: (row) => db.alertChannel.rows.find((c) => c.id === row.channelId),
			alertEvent: (row) => db.alertEvent.rows.find((e) => e.id === row.alertEventId),
		},
	});
	// SHIELD: alert maintenance windows.
	db.alertMaintenanceWindow = model("alertMaintenanceWindow", {
		prefix: "mw",
		defaults: () => ({
			enabled: true,
			startsAt: null,
			endsAt: null,
			weekdays: [],
			startTime: null,
			endTime: null,
			timeZone: "UTC",
			scope: "project",
			ruleIds: [],
			kinds: [],
			notifyCritical: false,
			createdByUserId: null,
			createdByEmail: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		}),
	});
	db.databaseConfig = model("databaseConfig", {
		relations: {},
	});
	// databaseConfig selects `project: { select: { organisationId } }`: resolve it from projects.
	db.project = model("project");
	const findConfig = db.databaseConfig.findUnique;
	db.databaseConfig.findUnique = async ({ where, select }) => {
		const row = await findConfig({ where });
		if (!row) return null;
		const project = db.project.rows.find((p) => p.id === row.projectId);
		const out = { ...row, project: project ? { organisationId: project.organisationId, name: project.name } : null };
		if (!select) return out;
		const picked = {};
		for (const key of Object.keys(select)) picked[key] = out[key];
		return picked;
	};
	db.user = model("user");
	db.auditEvent = model("auditEvent");
	// SHIELD: incidents and on-call.
	db.organisationUser = model("organisationUser", {
		prefix: "ou",
		relations: { user: (row) => db.user.rows.find((u) => u.id === row.userId) },
	});
	db.escalationPolicy = model("escalationPolicy", {
		prefix: "pol",
		defaults: () => ({ enabled: true, kinds: ["*"], minSeverity: "critical", services: [], groupBy: "service", autoResolve: true, levels: [], repeat: 0, createdByUserId: null, createdAt: new Date(), updatedAt: new Date() }),
	});
	db.incident = model("incident", {
		prefix: "inc",
		unique: [["organisationId", "openKey"]],
		defaults: () => ({
			policyId: null,
			service: "",
			status: "triggered",
			openKey: null,
			escalationLevel: 0,
			escalationLoop: 0,
			nextEscalationAt: null,
			alertCount: 1,
			firstAlertId: null,
			notifications: 0,
			triggeredAt: new Date(),
			lastAlertAt: new Date(),
			acknowledgedAt: null,
			acknowledgedByUserId: null,
			acknowledgedByEmail: null,
			resolvedAt: null,
			resolvedByUserId: null,
			resolvedByEmail: null,
			autoResolved: false,
			createdAt: new Date(),
			updatedAt: new Date(),
		}),
		relations: { policy: (row) => db.escalationPolicy.rows.find((p) => p.id === row.policyId) },
	});
	db.incidentAlert = model("incidentAlert", { prefix: "ia", unique: [["incidentId", "alertEventId"]], defaults: () => ({ createdAt: new Date() }) });
	db.incidentEvent = model("incidentEvent", {
		prefix: "ie",
		defaults: () => ({ actorType: "system", actorUserId: null, actorEmail: null, message: null, detail: {}, createdAt: new Date() }),
	});
	db.onCallOverride = model("onCallOverride", { prefix: "ovr", defaults: () => ({ createdByUserId: null, createdAt: new Date() }) });
	db.onCallSchedule = model("onCallSchedule", {
		prefix: "sch",
		defaults: () => ({ timeZone: "UTC", rotationDays: 7, participants: [], createdByUserId: null, createdAt: new Date(), updatedAt: new Date() }),
		relations: { overrides: (row) => db.onCallOverride.rows.filter((o) => o.scheduleId === row.id) },
	});
	db.incidentPage = model("incidentPage", {
		prefix: "pg",
		unique: [["incidentId", "userId", "action", "sequence"]],
		defaults: () => ({ level: 0, sequence: 1, status: "pending", attempts: 0, nextAttemptAt: new Date(), lockedUntil: null, lastError: null, sentAt: null, createdAt: new Date() }),
		relations: { incident: (row) => db.incident.rows.find((i) => i.id === row.incidentId) },
	});
	// SHIELD: uptime monitoring.
	db.uptimeMonitor = model("uptimeMonitor", {
		prefix: "mon",
		defaults: () => ({
			service: "",
			method: "GET",
			expectedStatus: "200-299",
			keyword: null,
			intervalMinutes: 5,
			timeoutSeconds: 10,
			failAfter: 2,
			severity: "critical",
			checkTls: true,
			tlsWarnDays: 14,
			enabled: true,
			status: "unknown",
			consecutiveFailures: 0,
			downSince: null,
			lastCheckedAt: null,
			nextCheckAt: new Date(0),
			lockedUntil: null,
			lastStatusCode: null,
			lastResponseMs: null,
			lastError: null,
			tlsExpiresAt: null,
			// SHIELD: multi-step synthetics.
			kind: "http",
			steps: null,
			secretsEncrypted: null,
			createdByUserId: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		}),
	});
	db.uptimeCheck = model("uptimeCheck", { prefix: "chk", defaults: () => ({ statusCode: null, responseMs: null, error: null, region: "shield360" }) });
	db.uptimeDay = model("uptimeDay", { prefix: "day", unique: [["monitorId", "day"]], defaults: () => ({ checks: 0, failures: 0, totalMs: BigInt(0), maxMs: 0 }) });
	// SHIELD: error tracking.
	db.errorIssue = model("errorIssue", {
		prefix: "iss",
		unique: [["databaseConfigId", "fingerprint"]],
		defaults: () => ({ source: "span", service: "", exceptionType: "", message: "", culprit: "", frames: "", status: "open", count: BigInt(0), releases: [], lastTraceId: null, lastSpanId: null, resolvedAt: null, resolvedByEmail: null, ignoredAt: null, regressedAt: null, createdAt: new Date(), updatedAt: new Date() }),
	});
	db.errorIssueScan = model("errorIssueScan", { prefix: "scan", unique: [["databaseConfigId"]], defaults: () => ({ lockedUntil: null, lastError: null, updatedAt: new Date() }) });
	db.incidentActionToken = model("incidentActionToken", { prefix: "tok", unique: [["nonceHash"]], defaults: () => ({ usedAt: null, createdAt: new Date() }) });
	// Incidents are created with a nested alert link: { alerts: { create: {...} } }.
	const createIncident = db.incident.create;
	db.incident.create = async ({ data, select }) => {
		const { alerts, ...rest } = data;
		const row = await createIncident({ data: rest, select });
		if (alerts && alerts.create) await db.incidentAlert.create({ data: { ...alerts.create, incidentId: row.id } });
		return row;
	};
	for (const name of ["incident", "escalationPolicy", "onCallSchedule"]) {
		const m = db[name];
		m.findUniqueOrThrow = async (args) => {
			const row = await m.findUnique(args);
			if (!row) {
				const err = new Error("Not found");
				err.code = "P2025";
				throw err;
			}
			return row;
		};
	}
	return db;
}

module.exports = { createAlertsDb, matches, model };
