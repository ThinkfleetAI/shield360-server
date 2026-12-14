/**
 * @jest-environment node
 *
 * SHIELD: licensing — an install's deployment id is generated once on first
 * start, kept, and never changed (also when two pods race for it); a
 * configured SHIELD360_DEPLOYMENT_ID always wins.
 */
const mockRow: { current: { id: string; deploymentId: string | null } | null } = { current: null };

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		platformState: {
			findUnique: jest.fn(async () => (mockRow.current ? { ...mockRow.current } : null)),
			create: jest.fn(async ({ data }: { data: { id: string; deploymentId: string } }) => {
				if (mockRow.current) throw new Error("unique violation");
				mockRow.current = { id: data.id, deploymentId: data.deploymentId };
				return mockRow.current;
			}),
			updateMany: jest.fn(async ({ where, data }: { where: { deploymentId: null }; data: { deploymentId: string } }) => {
				if (mockRow.current && mockRow.current.deploymentId === where.deploymentId) {
					mockRow.current.deploymentId = data.deploymentId;
					return { count: 1 };
				}
				return { count: 0 };
			}),
		},
	},
}));

import { deploymentIdOf } from "@/lib/licensing/store";

beforeEach(() => {
	mockRow.current = null;
});

describe("deploymentIdOf", () => {
	it("generates an id on first start and returns the same one after", async () => {
		const first = await deploymentIdOf({});
		expect(first).toMatch(/^s360d_[A-Za-z0-9]{20}$/);
		expect(await deploymentIdOf({})).toBe(first);
	});

	it("keeps the first id when two starts race", async () => {
		const [a, b] = await Promise.all([deploymentIdOf({}), deploymentIdOf({})]);
		expect(a).toBe(b);
	});

	it("fills an existing state row that has no id yet, and never replaces one", async () => {
		mockRow.current = { id: "singleton", deploymentId: null };
		const id = await deploymentIdOf({});
		expect(mockRow.current.deploymentId).toBe(id);
		mockRow.current.deploymentId = "s360d_alreadyhere";
		expect(await deploymentIdOf({})).toBe("s360d_alreadyhere");
	});

	it("uses SHIELD360_DEPLOYMENT_ID when it is set, without writing anything", async () => {
		expect(await deploymentIdOf({ SHIELD360_DEPLOYMENT_ID: " acme-prod " })).toBe("acme-prod");
		expect(mockRow.current).toBeNull();
	});
});
