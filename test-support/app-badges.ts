// SHIELD: "Secured by Shield360" badge — an in-memory stand-in for the Prisma
// models the badge reads and writes: app badges, the database configs and
// organisations they belong to, and the attestation keys statements are
// signed with. Only the calls the badge code makes are implemented.

type Row = Record<string, any>;

let counter = 0;
const cuid = () => `c${(++counter).toString(36).padStart(24, "0")}`;

function pick(row: Row | undefined, select?: Row): Row | null {
	if (!row) return null;
	if (!select) return { ...row };
	const out: Row = {};
	for (const key of Object.keys(select)) if (select[key] && !(typeof select[key] === "object")) out[key] = row[key];
	return out;
}

export type FakeConfig = { id: string; projectId: string; organisationId: string; organisationName: string };

export function createBadgeDb() {
	const badges: Row[] = [];
	const configs: FakeConfig[] = [];
	const keys: { databaseConfigId: string; keyId: string; publicKeyPem: string }[] = [];

	const matches = (row: Row, where: Row = {}) =>
		Object.entries(where).every(([k, v]) => {
			if (k === "databaseConfigId_app") return row.databaseConfigId === v.databaseConfigId && row.app === v.app;
			if (v && typeof v === "object" && "in" in v) return (v.in as unknown[]).includes(row[k]);
			return row[k] === v;
		});

	const db = {
		appBadge: {
			findUnique: async ({ where, select }: Row) => pick(badges.find((b) => matches(b, where)), select),
			findFirst: async ({ where, select }: Row) => pick(badges.find((b) => matches(b, where)), select),
			findMany: async ({ where, select }: Row) => badges.filter((b) => matches(b, where)).map((b) => pick(b, select)),
			create: async ({ data, select }: Row) => {
				if (badges.some((b) => b.databaseConfigId === data.databaseConfigId && b.app === data.app)) throw new Error("Unique constraint failed");
				const now = new Date();
				const row = { id: cuid(), status: "pending", results: null, evaluatedAt: null, lastVerifiedAt: null, failingSince: null, createdAt: now, updatedAt: now, ...data };
				badges.push(row);
				return pick(row, select);
			},
			update: async ({ where, data }: Row) => {
				const row = badges.find((b) => matches(b, where));
				if (!row) throw new Error("Record not found");
				Object.assign(row, data, { updatedAt: new Date() });
				return { ...row };
			},
			updateMany: async ({ where, data }: Row) => {
				const rows = badges.filter((b) => matches(b, where));
				rows.forEach((row) => Object.assign(row, data, { updatedAt: new Date() }));
				return { count: rows.length };
			},
			deleteMany: async ({ where }: Row) => {
				const before = badges.length;
				for (let i = badges.length - 1; i >= 0; i--) if (matches(badges[i], where)) badges.splice(i, 1);
				return { count: before - badges.length };
			},
		},
		databaseConfig: {
			findUnique: async ({ where }: Row) => {
				const c = configs.find((x) => x.id === where.id);
				return c ? { projectId: c.projectId, project: { organisationId: c.organisationId, organisation: { id: c.organisationId, name: c.organisationName } } } : null;
			},
		},
		attestationKey: { findFirst: async ({ where }: Row) => keys.find((k) => k.keyId === where.keyId) ?? null },
		retiredAttestationKey: { findFirst: async () => null },
	};

	return {
		db,
		badges,
		addConfig: (config: FakeConfig) => configs.push(config),
		addKey: (key: { databaseConfigId: string; keyId: string; publicKeyPem: string }) => keys.push(key),
		reset: () => {
			badges.length = 0;
			configs.length = 0;
			keys.length = 0;
		},
	};
}
