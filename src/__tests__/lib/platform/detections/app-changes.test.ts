/**
 * @jest-environment node
 *
 * SHIELD: detections from logs — the app changes signal: flag and settings
 * changes and deploys, by app; a release read that fails fails the
 * evaluation instead of silently dropping deploys.
 */
const findUnique = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: (...a: unknown[]) => findUnique(...a) } } }));
const connector = jest.fn();
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(),
	connectorDataCollector: (...a: unknown[]) => connector(...a),
	intelligenceDataCollector: jest.fn(),
}));
const changes = jest.fn();
jest.mock("@/lib/behavior/live", () => ({ changes: (...a: unknown[]) => changes(...a) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { readAppChanges } from "@/lib/platform/detections/run";

const TENANT = "11111111-1111-4111-8111-111111111111";
const END = new Date("2026-10-30T12:00:00.000Z");
const START = new Date(END.getTime() - 3_600_000);

beforeEach(() => {
	findUnique.mockResolvedValue({ projectId: "p1", project: { organisationId: "o1" } });
	changes.mockResolvedValue([
		{ kind: "flag", label: "checkout-v2 enabled", at: END.getTime() - 600_000, entity: "checkout" },
		{ kind: "config", label: "settings.update", at: END.getTime() - 500_000, entity: null },
	]);
});

it("reads flag and settings changes and deploys that name an app, and nothing else about them", async () => {
	const first = Math.floor((END.getTime() - 900_000) / 1000);
	connector.mockResolvedValue({ err: null, data: [{ entity: "search", release: "1.0", first: first - 86_400 }, { entity: "search", release: "1.1", first }] });
	const events = await readAppChanges(TENANT, START, END);
	expect(events).toEqual([
		{ at: first * 1000, fields: { kind: "deploy" }, dims: { app: "search" } },
		{ at: END.getTime() - 600_000, fields: { kind: "flag" }, dims: { app: "checkout" } },
	]);
	expect(changes).toHaveBeenCalledWith({ id: TENANT, projectId: "p1", organisationId: "o1" }, START, END);
});

it("treats a release series that does not exist yet as no deploys", async () => {
	connector.mockResolvedValue({ err: "Code: 60. DB::Exception: Table default.shield360_behavior_series doesn't exist", data: [] });
	await expect(readAppChanges(TENANT, START, END)).resolves.toHaveLength(1);
});

it("fails when the release read fails, so the rule records an error instead of missing deploys", async () => {
	connector.mockResolvedValue({ err: "Code: 159. DB::Exception: Timeout exceeded", data: [] });
	await expect(readAppChanges(TENANT, START, END)).rejects.toThrow("Timeout exceeded");
	connector.mockRejectedValue(new Error("socket hang up"));
	await expect(readAppChanges(TENANT, START, END)).rejects.toThrow("socket hang up");
});
