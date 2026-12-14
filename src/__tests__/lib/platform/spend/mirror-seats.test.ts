/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		subscription: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
		subscriptionSeat: { findMany: jest.fn(), upsert: jest.fn(), update: jest.fn() },
	},
}));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
}));

import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { catalogFor, describeMirror, mirrorVendorSeats, resolveUserName } from "@/lib/platform/spend/mirror-seats";

const db = prisma as unknown as {
	subscription: { findFirst: jest.Mock; create: jest.Mock; update: jest.Mock };
	subscriptionSeat: { findMany: jest.Mock; upsert: jest.Mock; update: jest.Mock };
};
const read = dataCollector as jest.Mock;

const seat = (user: string, over: Record<string, unknown> = {}) => ({
	product: "Copilot Business",
	user,
	displayName: user.split("@")[0],
	plan: "business",
	monthlyCost: 19,
	currency: "USD",
	assignedAt: null,
	lastActiveAt: null,
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	read.mockResolvedValue({ err: null, data: [{ user_name: "ana", upn: "ana@acme.test", email: "ana@acme.test" }] });
	db.subscription.findFirst.mockResolvedValue(null);
	db.subscription.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "sub-1", ...data }));
	db.subscription.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "sub-1", ...data }));
	db.subscriptionSeat.findMany.mockResolvedValue([]);
});

describe("catalogFor", () => {
	it("maps the vendors' product names onto catalog plans, and nothing else", () => {
		expect(catalogFor("Copilot Business")).toEqual({ vendor: "github", plan: "copilot-business" });
		expect(catalogFor("Copilot Enterprise")).toEqual({ vendor: "github", plan: "copilot-enterprise" });
		expect(catalogFor("Cursor Business")).toEqual({ vendor: "cursor", plan: "cursor-teams" });
		expect(catalogFor("ChatGPT Enterprise")).toEqual({ vendor: "openai", plan: "chatgpt-enterprise" });
		expect(catalogFor("Cursor usage")).toBeNull();
		expect(catalogFor("OpenAI API")).toBeNull();
	});
});

describe("resolveUserName", () => {
	const directory = new Map([["ana@acme.test", "ana"]]);
	it("uses the directory when it knows the person, and the email's local part as a guess otherwise", () => {
		expect(resolveUserName("Ana@Acme.test", directory)).toEqual({ userName: "ana", guessed: false });
		expect(resolveUserName("bob@acme.test", directory)).toEqual({ userName: "bob", guessed: true });
		expect(resolveUserName("octocat", directory)).toEqual({ userName: "octocat", guessed: true });
		expect(resolveUserName("  ", directory)).toBeNull();
	});
});

describe("mirrorVendorSeats", () => {
	it("creates a catalog-shaped subscription for the product and assigns each holder a seat", async () => {
		const outcome = await mirrorVendorSeats("db-1", "spend:1", [seat("ana@acme.test"), seat("bob@acme.test")]);
		expect(db.subscription.create).toHaveBeenCalledWith({
			data: expect.objectContaining({
				databaseConfigId: "db-1",
				managedBy: "spend:1:Copilot Business",
				name: "Copilot Business",
				vendor: "github",
				seatCostMonthly: 19,
				seatsPurchased: 2,
				matchTools: "copilot,copilot-cli,github-copilot",
			}),
		});
		expect(db.subscriptionSeat.upsert).toHaveBeenCalledTimes(2);
		expect(db.subscriptionSeat.upsert.mock.calls.map(([arg]) => arg.create.userName).sort()).toEqual(["ana", "bob"]);
		expect(outcome).toEqual({ subscriptions: 1, assigned: 2, released: 0, guessed: 1 });
		expect(describeMirror(outcome)).toBe("1 subscription kept in step, 2 seats assigned, 1 matched by email only");
	});

	it("updates the subscription it made before, leaves held seats alone, and releases seats the vendor dropped", async () => {
		db.subscription.findFirst.mockResolvedValue({ id: "sub-1" });
		db.subscriptionSeat.findMany.mockResolvedValue([
			{ id: "seat-ana", userName: "ana", releasedAt: null },
			{ id: "seat-old", userName: "old", releasedAt: null },
			{ id: "seat-gone", userName: "gone", releasedAt: new Date("2026-01-01") },
		]);
		const outcome = await mirrorVendorSeats("db-1", "spend:1", [seat("ana@acme.test")]);
		expect(db.subscription.create).not.toHaveBeenCalled();
		expect(db.subscription.update).toHaveBeenCalledWith({ where: { id: "sub-1" }, data: expect.objectContaining({ seatsPurchased: 1 }) });
		expect(db.subscriptionSeat.upsert).not.toHaveBeenCalled();
		expect(db.subscriptionSeat.update).toHaveBeenCalledTimes(1);
		expect(db.subscriptionSeat.update).toHaveBeenCalledWith({ where: { id: "seat-old" }, data: { releasedAt: expect.any(Date) } });
		expect(outcome).toEqual({ subscriptions: 1, assigned: 0, released: 1, guessed: 0 });
	});

	it("ignores products that are not seats, and does nothing with no seats", async () => {
		await mirrorVendorSeats("db-1", "spend:1", [seat("ana@acme.test", { product: "Cursor usage" })]);
		expect(db.subscription.create).not.toHaveBeenCalled();
		expect(await mirrorVendorSeats("db-1", "spend:1", [])).toEqual({ subscriptions: 0, assigned: 0, released: 0, guessed: 0 });
		expect(describeMirror({ subscriptions: 0, assigned: 0, released: 0, guessed: 0 })).toBe("");
	});
});
