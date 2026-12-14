// SHIELD: central policy — an in-memory Prisma with the models the
// enforcement policy reads and writes: environments (database configs) and
// their projects, collector_policy rows, the organisation's enforcement
// policy and environment overrides. Only the query shapes the code uses.
// SHIELD: change control — and its settings, pending changes and the
// enforcement policy's versions, with interactive transactions.
// SHIELD: policy targeting — group and person targets, the SCIM directory
// (users, groups, memberships) and company AI account readings they resolve by.
//
// A .js file so jest's testMatch does not treat it as a suite.

function uniqueViolation() {
	const err = new Error("Unique constraint failed");
	err.code = "P2002";
	return err;
}

// Like Prisma's own, a query runs when it is awaited, not when it is made,
// so the operations handed to $transaction run inside it.
function op(impl) {
	return jest.fn((...args) => {
		let started = null;
		const run = () => (started = started || impl(...args));
		return { then: (resolve, reject) => run().then(resolve, reject), catch: (reject) => run().catch(reject) };
	});
}

function createEnforcementDb() {
	const state = {
		// id -> { id, name, environment, createdAt, project: { id, name, organisationId } | null }
		configs: new Map(),
		collectorPolicy: new Map(),
		enforcementPolicy: new Map(),
		overrides: new Map(),
		failNextPolicyCreate: false,
		// SHIELD: change control.
		changeControl: new Map(),
		pending: [],
		versions: [],
		users: new Map(),
		members: [],
		// SHIELD: policy targeting.
		targets: [],
		scimUsers: [],
		scimGroups: [],
		accounts: [],
	};
	let seq = 0;
	// Prisma-like where: equality, { in }, { not }.
	const matches = (row, where = {}) =>
		Object.entries(where).every(([k, v]) => {
			if (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v)) {
				if ("in" in v) return v.in.includes(row[k]);
				if ("notIn" in v) return !v.notIn.includes(row[k]);
				if ("not" in v) return row[k] !== v.not;
			}
			return row[k] === v;
		});
	const ordered = (rows, orderBy) => {
		const list = [...rows];
		for (const o of [].concat(orderBy || []).reverse()) {
			const [[key, dir]] = Object.entries(o);
			list.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (dir === "desc" ? -1 : 1));
		}
		return list;
	};
	const clone = (v) => (v ? JSON.parse(JSON.stringify(v), (k, x) => (k.endsWith("At") && typeof x === "string" ? new Date(x) : x)) : v);
	const inIds = (where) => (where && where.databaseConfigId && where.databaseConfigId.in) || null;

	const db = {
		state,
		addConfig({ id, organisationId = "org-1", environment = "production", createdAt = new Date(0), name = id, projectName = "Web" }) {
			state.configs.set(id, {
				id,
				name,
				environment,
				createdAt,
				project: organisationId ? { id: `proj-${organisationId}`, name: projectName, organisationId } : null,
			});
		},
		addCollectorPolicy(row) {
			state.collectorPolicy.set(row.databaseConfigId, { ...row });
		},
		addUser({ id, email = `${id}@example.com`, name = id, organisationId = "org-1" }) {
			state.users.set(id, { id, email, name });
			state.members.push({ organisationId, userId: id, createdAt: new Date() });
		},
		// SHIELD: policy targeting — the directory and AI account readings.
		addScimGroup({ id, displayName = id, organisationId = "org-1" }) {
			state.scimGroups.push({ id, displayName, organisationId, members: [] });
		},
		addScimUser({ id, userName, email = "", organisationId = "org-1", active = true, groups = [] }) {
			state.scimUsers.push({ id, userName, email, organisationId, active });
			for (const groupId of groups) state.scimGroups.find((g) => g.id === groupId).members.push(id);
		},
		addAccountIdentity(row) {
			state.accounts.push({ accountKind: "company", identifierKind: "email", identifierStored: "full", ...row });
		},
		addTarget({ organisationId = "org-1", kind, targetKey, label = targetKey, overrides }) {
			state.targets.push({ id: `tg${++seq}`, organisationId, kind, targetKey, label, overrides: JSON.stringify(overrides), updatedByUserId: null, createdAt: new Date(), updatedAt: new Date() });
		},
		enforcementTarget: {
			findMany: op(async ({ where, orderBy }) => ordered(state.targets.filter((r) => matches(r, where)), orderBy).map(clone)),
			findUnique: op(async ({ where }) => {
				const k = where.organisationId_kind_targetKey;
				return clone(state.targets.find((r) => r.organisationId === k.organisationId && r.kind === k.kind && r.targetKey === k.targetKey)) || null;
			}),
			upsert: op(async ({ where, create, update }) => {
				const k = where.organisationId_kind_targetKey;
				const existing = state.targets.find((r) => r.organisationId === k.organisationId && r.kind === k.kind && r.targetKey === k.targetKey);
				if (existing) Object.assign(existing, update, { updatedAt: new Date() });
				else state.targets.push({ id: `tg${++seq}`, updatedByUserId: null, createdAt: new Date(), updatedAt: new Date(), ...create });
				return clone(existing || state.targets[state.targets.length - 1]);
			}),
			deleteMany: op(async ({ where }) => {
				const keep = state.targets.filter((r) => !matches(r, where));
				const count = state.targets.length - keep.length;
				state.targets.splice(0, state.targets.length, ...keep);
				return { count };
			}),
			updateMany: op(async ({ where, data }) => {
				const hit = state.targets.filter((r) => matches(r, where));
				for (const r of hit) Object.assign(r, data, { updatedAt: new Date() });
				return { count: hit.length };
			}),
			create: op(async ({ data }) => {
				if (state.targets.some((r) => r.organisationId === data.organisationId && r.kind === data.kind && r.targetKey === data.targetKey)) throw uniqueViolation();
				const row = { id: `tg${++seq}`, updatedByUserId: null, createdAt: new Date(), updatedAt: new Date(), ...data };
				state.targets.push(row);
				return clone(row);
			}),
		},
		scimGroup: {
			findFirst: op(async ({ where }) => {
				const g = state.scimGroups.find((x) => x.id === where.id && x.organisationId === where.organisationId);
				return g ? { id: g.id, displayName: g.displayName } : null;
			}),
			findMany: op(async ({ where }) =>
				state.scimGroups
					.filter((g) => g.organisationId === where.organisationId)
					.sort((a, b) => (a.displayName < b.displayName ? -1 : 1))
					.map((g) => ({ id: g.id, displayName: g.displayName, _count: { members: g.members.length } }))
			),
		},
		scimUser: {
			// Only the OR of userName equals / startsWith and user e-mail equals, case-insensitive.
			findMany: op(async ({ where }) => {
				const lower = (v) => String(v || "").toLowerCase();
				const hit = (u, c) =>
					(c.userName && "equals" in c.userName && lower(u.userName) === lower(c.userName.equals)) ||
					(c.userName && "startsWith" in c.userName && lower(u.userName).startsWith(lower(c.userName.startsWith))) ||
					(c.user && lower(u.email) === lower(c.user.email.equals) && !!u.email);
				return state.scimUsers
					.filter((u) => u.organisationId === where.organisationId && u.active === where.active && (where.OR || []).some((c) => hit(u, c)))
					.map((u) => ({
						userName: u.userName,
						user: { email: u.email },
						groups: state.scimGroups.filter((g) => g.members.includes(u.id)).map((g) => ({ groupId: g.id })),
					}));
			}),
		},
		// Collection narrowing: none in these tests.
		collectionOverride: {
			findMany: op(async () => []),
		},
		aiAccountIdentity: {
			findMany: op(async ({ where }) => state.accounts.filter((r) => matches(r, where)).map((r) => ({ userName: r.userName, identifierFull: r.identifierFull }))),
		},
		user: {
			findMany: op(async ({ where }) => Array.from(state.users.values()).filter((u) => matches(u, where)).map(clone)),
		},
		organisationUser: {
			findMany: op(async ({ where }) =>
				state.members.filter((m) => matches(m, where)).map((m) => ({ ...clone(m), user: clone(state.users.get(m.userId)) }))
			),
		},
		policyChangeControl: {
			findUnique: op(async ({ where }) => clone(state.changeControl.get(where.organisationId)) || null),
			upsert: op(async ({ where, create, update }) => {
				const existing = state.changeControl.get(where.organisationId);
				const defaults = { requireApproval: false, commentMode: "off", freezeEnabled: false, freezeStartsAt: null, freezeEndsAt: null, freezeReason: "", freezeExceptionUserIds: [], createdAt: new Date() };
				const row = existing ? { ...existing, ...update, updatedAt: new Date() } : { ...defaults, ...create, updatedAt: new Date() };
				state.changeControl.set(where.organisationId, row);
				return clone(row);
			}),
		},
		pendingPolicyChange: {
			create: op(async ({ data }) => {
				const row = { id: `chg${++seq}`, decidedByUserId: null, decidedAt: null, decisionComment: "", appliedAt: null, createdAt: new Date(Date.now() + seq), updatedAt: new Date(), ...data };
				state.pending.push(row);
				return clone(row);
			}),
			count: op(async ({ where }) => state.pending.filter((r) => matches(r, where)).length),
			findMany: op(async ({ where, orderBy, take }) => ordered(state.pending.filter((r) => matches(r, where)), orderBy).slice(0, take ?? Infinity).map(clone)),
			findFirst: op(async ({ where }) => clone(state.pending.find((r) => matches(r, where))) || null),
			updateMany: op(async ({ where, data }) => {
				const hit = state.pending.filter((r) => matches(r, where));
				for (const r of hit) Object.assign(r, data, { updatedAt: new Date() });
				return { count: hit.length };
			}),
			update: op(async ({ where, data }) => {
				const row = state.pending.find((r) => r.id === where.id);
				Object.assign(row, data);
				return clone(row);
			}),
		},
		enforcementPolicyVersion: {
			findFirst: op(async ({ where, orderBy }) => clone(ordered(state.versions.filter((r) => matches(r, where)), orderBy)[0]) || null),
			findMany: op(async ({ where, orderBy, take }) => ordered(state.versions.filter((r) => matches(r, where)), orderBy).slice(0, take ?? Infinity).map(clone)),
			create: op(async ({ data }) => {
				if (state.versions.some((v) => v.organisationId === data.organisationId && v.scopeKey === data.scopeKey && v.version === data.version)) throw uniqueViolation();
				const row = { id: `ver${++seq}`, comment: "", source: "direct", changedByUserId: null, approvedByUserId: null, pendingChangeId: null, revertedFromVersion: null, createdAt: new Date(Date.now() + seq), ...data };
				state.versions.push(row);
				return clone(row);
			}),
		},
		databaseConfig: {
			findUnique: op(async ({ where }) => {
				const c = state.configs.get(where.id);
				return c ? clone(c) : null;
			}),
			findMany: op(async ({ where }) => {
				const org = where.project.organisationId;
				return Array.from(state.configs.values())
					.filter((c) => c.project && c.project.organisationId === org)
					.sort((a, b) => a.createdAt - b.createdAt)
					.map(clone);
			}),
		},
		collectorPolicy: {
			findUnique: op(async ({ where }) => clone(state.collectorPolicy.get(where.databaseConfigId)) || null),
			findMany: op(async ({ where }) => (inIds(where) || []).map((id) => state.collectorPolicy.get(id)).filter(Boolean).map(clone)),
			upsert: op(async ({ where, create, update }) => {
				const existing = state.collectorPolicy.get(where.databaseConfigId);
				const row = existing ? { ...existing, ...update } : { browsingLevel: "off", netObserve: false, fingerprintKeys: false, agentGuardFiles: true, agentGuard: "off", ...create };
				state.collectorPolicy.set(where.databaseConfigId, row);
				return clone(row);
			}),
		},
		enforcementPolicy: {
			findUnique: op(async ({ where }) => clone(state.enforcementPolicy.get(where.organisationId)) || null),
			create: op(async ({ data }) => {
				if (state.failNextPolicyCreate || state.enforcementPolicy.has(data.organisationId)) {
					state.failNextPolicyCreate = false;
					throw uniqueViolation();
				}
				const row = { id: `ep-${data.organisationId}`, updatedByUserId: null, createdAt: new Date(), updatedAt: new Date(), ...data };
				state.enforcementPolicy.set(data.organisationId, row);
				return clone(row);
			}),
			update: op(async ({ where, data }) => {
				const row = { ...state.enforcementPolicy.get(where.organisationId), ...data, updatedAt: new Date() };
				state.enforcementPolicy.set(where.organisationId, row);
				return clone(row);
			}),
			updateMany: op(async ({ where, data }) => {
				const existing = state.enforcementPolicy.get(where.organisationId);
				if (!existing || !matches(existing, where)) return { count: 0 };
				state.enforcementPolicy.set(where.organisationId, { ...existing, ...data, updatedAt: new Date() });
				return { count: 1 };
			}),
		},
		enforcementPolicyOverride: {
			findUnique: op(async ({ where }) => clone(state.overrides.get(where.databaseConfigId)) || null),
			findMany: op(async ({ where }) => (inIds(where) || []).map((id) => state.overrides.get(id)).filter(Boolean).map(clone)),
			upsert: op(async ({ where, create, update }) => {
				const existing = state.overrides.get(where.databaseConfigId);
				const row = existing ? { ...existing, ...update, updatedAt: new Date() } : { id: `ov-${where.databaseConfigId}`, updatedByUserId: null, createdAt: new Date(), updatedAt: new Date(), ...create };
				state.overrides.set(where.databaseConfigId, row);
				return clone(row);
			}),
			deleteMany: op(async ({ where }) => {
				const existing = state.overrides.get(where.databaseConfigId);
				if (!existing || !matches(existing, where)) return { count: 0 };
				state.overrides.delete(where.databaseConfigId);
				return { count: 1 };
			}),
			updateMany: op(async ({ where, data }) => {
				const existing = state.overrides.get(where.databaseConfigId);
				if (!existing || !matches(existing, where)) return { count: 0 };
				state.overrides.set(where.databaseConfigId, { ...existing, ...data, updatedAt: new Date() });
				return { count: 1 };
			}),
			create: op(async ({ data }) => {
				if (state.overrides.has(data.databaseConfigId)) throw uniqueViolation();
				const row = { id: `ov-${data.databaseConfigId}`, updatedByUserId: null, createdAt: new Date(), updatedAt: new Date(), ...data };
				state.overrides.set(data.databaseConfigId, row);
				return clone(row);
			}),
		},
		// The array form and the interactive form (a function given this
		// client): every operation or none. A failure restores the state as it
		// was before the transaction.
		$transaction: jest.fn(async (operations) => {
			const snapshot = {
				enforcementPolicy: new Map(state.enforcementPolicy),
				overrides: new Map(state.overrides),
				versions: state.versions.map((v) => ({ ...v })),
				pending: state.pending.map((p) => ({ ...p })),
				targets: state.targets.map((t) => ({ ...t })),
			};
			try {
				if (typeof operations === "function") return await operations(db);
				const results = [];
				for (const op of operations) results.push(await op);
				return results;
			} catch (err) {
				state.enforcementPolicy = snapshot.enforcementPolicy;
				state.overrides = snapshot.overrides;
				state.versions.splice(0, state.versions.length, ...snapshot.versions);
				state.pending.splice(0, state.pending.length, ...snapshot.pending);
				state.targets.splice(0, state.targets.length, ...snapshot.targets);
				throw err;
			}
		}),
	};
	return db;
}

module.exports = { createEnforcementDb };
