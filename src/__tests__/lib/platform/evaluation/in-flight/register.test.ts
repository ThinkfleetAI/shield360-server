/**
 * @jest-environment node
 *
 * SHIELD: in-flight evaluation — importing the ingest module alone registers
 * the retention tap (no reliance on start-up code), idempotently, and nothing
 * touches how the process shuts down.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/otlp/enrich", () => ({ enrichTables: jest.fn() }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn() }));

const KEY = Symbol.for("shield360.retention.inFlightTap");

beforeEach(() => {
	jest.resetModules();
	delete (globalThis as Record<symbol, unknown>)[KEY];
	delete (globalThis as Record<symbol, unknown>)[Symbol.for("shield360.evaluation.inFlight")];
	delete process.env.SHIELD360_INFLIGHT_EVALUATIONS;
});

it("registers the tap when the OTLP write module is imported", async () => {
	const sigterm = process.listenerCount("SIGTERM");
	const exit = jest.spyOn(process, "exit").mockImplementation((() => undefined) as never);
	await import("@/lib/platform/otlp/write");
	const { hasInFlightContentTap } = await import("@/lib/platform/retention/in-flight");
	expect(hasInFlightContentTap()).toBe(true);
	// Shutdown behaviour is untouched.
	expect(process.listenerCount("SIGTERM")).toBe(sigterm);
	expect(exit).not.toHaveBeenCalled();
	exit.mockRestore();
});

it("registers the tap when the collector proxy module is imported", async () => {
	await import("@/lib/platform/collector/otlp-proxy");
	const { hasInFlightContentTap } = await import("@/lib/platform/retention/in-flight");
	expect(hasInFlightContentTap()).toBe(true);
});

it("registers once, however often it is asked, and not at all when turned off", async () => {
	const { registerInFlightEvaluations } = await import("@/lib/platform/evaluation/in-flight");
	expect(registerInFlightEvaluations()).toBe(true);
	const first = (globalThis as Record<symbol, unknown>)[KEY];
	expect(registerInFlightEvaluations()).toBe(true);
	expect((globalThis as Record<symbol, unknown>)[KEY]).toBe(first);

	delete (globalThis as Record<symbol, unknown>)[KEY];
	process.env.SHIELD360_INFLIGHT_EVALUATIONS = "false";
	expect(registerInFlightEvaluations()).toBe(false);
	expect((globalThis as Record<symbol, unknown>)[KEY]).toBeUndefined();
});
