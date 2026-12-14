/**
 * @jest-environment node
 *
 * A provisioned tenant's read-write ClickHouse password is stored encrypted.
 */
const create = jest.fn(async ({ data }: any) => ({ id: "cfg-new", ...data }));
jest.mock("server-only", () => ({}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: {
			findFirst: jest.fn(async () => null),
			create: (args: any) => create(args),
			findUnique: jest.fn(async () => ({ id: "cfg-new" })),
		},
		databaseConfigUser: { create: jest.fn(async () => ({})), findFirst: jest.fn(async () => ({ id: "owner" })) },
		telemetrySourceBinding: {
			upsert: jest.fn(async () => ({})),
			findMany: jest.fn(async () => ["traces", "logs", "metrics", "intelligence"].map((signal) => ({ signal }))),
		},
		projectEnvironment: { upsert: jest.fn(async () => ({})) },
	},
}));
jest.mock("@/clickhouse/migrations", () => ({ __esModule: true, default: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/otlp/tables", () => ({ missingOtelTables: jest.fn(async () => []) }));
const command = jest.fn(async () => undefined);
jest.mock("@clickhouse/client", () => ({ createClient: jest.fn(() => ({ command, close: jest.fn(async () => undefined) })) }));

import { provisionTenantDatabase } from "@/lib/tenancy/provision";
import { openDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";

const ORIGINAL_ENV = process.env;
beforeEach(() => {
	process.env = { ...ORIGINAL_ENV, SHIELD360_EDITION: "cloud", INIT_DB_PASSWORD: "admin", SHIELD360_VAULT_ENCRYPTION_KEY: "provision-key" };
});
afterAll(() => {
	process.env = ORIGINAL_ENV;
});

it("stores the generated password encrypted, and it opens to the one ClickHouse was given", async () => {
	const result = await provisionTenantDatabase({ projectId: "proj1", userId: "u1", tier: "paid" });
	expect(result).toMatchObject({ provisioned: true });
	const stored = create.mock.calls[0][0].data.password as string;
	expect(stored).toMatch(/^enc:v1:/);
	const plaintext = openDatabaseConfigPassword(stored);
	expect(plaintext).toMatch(/^Sh-[0-9a-f]{64}$/);
	const ddl = (command.mock.calls as any[]).map(([arg]) => arg.query).join("\n");
	expect(ddl).toContain(`BY '${plaintext}'`);
	expect(ddl).not.toContain(stored);
});
