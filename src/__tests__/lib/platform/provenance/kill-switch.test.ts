/**
 * @jest-environment node
 *
 * SHIELD: activity provenance — the deployment's kill switch
 * (PROVENANCE_ENABLED=false): no sink is registered where ingest runs,
 * nothing is assembled or delivered, nothing touches the chain head, and
 * verification says "disabled" without reading anything. Unset, each
 * organisation's setting decides (resolveProvenanceSetting): no row records
 * by default, a row the migration left null follows the deployment's old
 * default (true or 1 recorded), a choice is kept.
 */
const mockDb = {
	$transaction: jest.fn(),
	provenanceChainHead: { findUnique: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// jest.setup.ts stubs register for every other suite; this one tests it.
jest.unmock("@/lib/platform/provenance/register");
jest.mock("@/lib/platform/provenance/assemble", () => ({ recordsFromTraces: jest.fn(() => []) }));

import { provenanceEnabled, provenanceLegacyDefault, resolveProvenanceSetting } from "@/lib/platform/provenance/enabled";
import { captureTraceProvenance, deliverProvenance, hasProvenanceSink, registerProvenanceSink } from "@/lib/platform/provenance/sink";
import { recordsFromTraces } from "@/lib/platform/provenance/assemble";
import { verifyProvenance } from "@/lib/platform/provenance/verify";
import { connectorDataCollector } from "@/lib/platform/common";
import { sample, TENANT } from "../../../../../test-support/provenance-chain";

const settings = {} as never;

afterEach(() => {
	delete process.env.PROVENANCE_ENABLED;
	registerProvenanceSink(null);
	jest.clearAllMocks();
});

it("stops recording only when PROVENANCE_ENABLED says false, 0, off or no", () => {
	expect(provenanceEnabled()).toBe(true);
	for (const off of ["false", "FALSE", " 0 ", "off", "no"]) {
		process.env.PROVENANCE_ENABLED = off;
		expect(provenanceEnabled()).toBe(false);
	}
	for (const on of ["", "true", "1", "yes", "anything"]) {
		process.env.PROVENANCE_ENABLED = on;
		expect(provenanceEnabled()).toBe(true);
	}
});

it("resolves an organization: new ones record, ones that predate the setting keep the old default, a choice is kept", () => {
	// No row: an organisation created since the setting arrived.
	expect(resolveProvenanceSetting(null)).toEqual({ enabled: true, source: "default" });
	// A row the migration left null: the deployment's old default (off unless true or 1).
	expect(provenanceLegacyDefault()).toBe(false);
	expect(resolveProvenanceSetting({ enabled: null })).toEqual({ enabled: false, source: "legacy" });
	process.env.PROVENANCE_ENABLED = "true";
	expect(resolveProvenanceSetting({ enabled: null })).toEqual({ enabled: true, source: "legacy" });
	process.env.PROVENANCE_ENABLED = "1";
	expect(provenanceLegacyDefault()).toBe(true);
	// An administrator's choice wins over both.
	delete process.env.PROVENANCE_ENABLED;
	expect(resolveProvenanceSetting({ enabled: false })).toEqual({ enabled: false, source: "organisation" });
	expect(resolveProvenanceSetting({ enabled: true })).toEqual({ enabled: true, source: "organisation" });
	// The kill switch wins over everything.
	process.env.PROVENANCE_ENABLED = "false";
	for (const row of [null, { enabled: null }, { enabled: true }]) expect(resolveProvenanceSetting(row)).toEqual({ enabled: false, source: "deployment_off" });
});

it("registers no sink where ingest runs when switched off, and the queue's sink otherwise", () => {
	process.env.PROVENANCE_ENABLED = "false";
	jest.isolateModules(() => {
		require("@/lib/platform/provenance/register");
		expect(require("@/lib/platform/provenance/sink").hasProvenanceSink()).toBe(false);
	});
	delete process.env.PROVENANCE_ENABLED;
	jest.isolateModules(() => {
		require("@/lib/platform/provenance/register");
		expect(require("@/lib/platform/provenance/sink").hasProvenanceSink()).toBe(true);
		const queue = require("@/lib/platform/provenance/queue");
		queue.configureProvenanceQueue({ writer: null });
		require("@/lib/platform/provenance/sink").registerProvenanceSink(null);
	});
});

it("neither assembles nor delivers when switched off, even with a sink registered", async () => {
	process.env.PROVENANCE_ENABLED = "false";
	const sink = jest.fn();
	registerProvenanceSink(sink);
	expect(hasProvenanceSink()).toBe(false);
	await captureTraceProvenance(TENANT, settings, { resourceSpans: [] }, true);
	await deliverProvenance(TENANT, [sample(1)]);
	expect(recordsFromTraces).not.toHaveBeenCalled();
	expect(sink).not.toHaveBeenCalled();
	expect(mockDb.$transaction).not.toHaveBeenCalled();
	expect(connectorDataCollector).not.toHaveBeenCalled();

	delete process.env.PROVENANCE_ENABLED;
	await deliverProvenance(TENANT, [sample(1)]);
	expect(sink).toHaveBeenCalledTimes(1);
});

it("assembles nothing for an organization that does not record, whatever the deployment allows", async () => {
	registerProvenanceSink(jest.fn());
	await captureTraceProvenance(TENANT, settings, { resourceSpans: [] }, false);
	expect(recordsFromTraces).not.toHaveBeenCalled();
	await captureTraceProvenance(TENANT, settings, { resourceSpans: [] }, true);
	expect(recordsFromTraces).toHaveBeenCalledTimes(1);
});

it("hands records to the sink without waiting for it, and never throws", async () => {
	process.env.PROVENANCE_ENABLED = "true";
	let finish!: () => void;
	const slow = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
	registerProvenanceSink(slow);
	await expect(deliverProvenance(TENANT, [sample(1)])).resolves.toBeUndefined();
	expect(slow).toHaveBeenCalled();
	finish();
	registerProvenanceSink(() => {
		throw new Error("boom");
	});
	await expect(deliverProvenance(TENANT, [sample(2)])).resolves.toBeUndefined();
});

it("reports verification as disabled, not broken, without reading anything", async () => {
	process.env.PROVENANCE_ENABLED = "false";
	const result = await verifyProvenance(TENANT, {});
	expect(result).toMatchObject({ ok: true, disabled: true, empty: true, firstBrokenSeq: null, categories: { tampered: 0, writeFailed: 0 } });
	expect(mockDb.provenanceChainHead.findUnique).not.toHaveBeenCalled();
	expect(connectorDataCollector).not.toHaveBeenCalled();
});
