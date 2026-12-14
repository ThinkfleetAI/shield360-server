/**
 * @jest-environment node
 *
 * SHIELD: in-flight evaluation — the buffer holds content in memory only,
 * never blocks ingest, refuses when full (counted as expired), keeps
 * per-tenant concurrency and rate caps, expires old jobs, and lets the
 * content go whatever the outcome.
 */
import { InFlightBuffer, type InFlightJob, type JobResult } from "@/lib/platform/evaluation/in-flight/buffer";
import type { InFlightCandidate } from "@/lib/platform/evaluation/in-flight/select";

const candidate = (spanId: string): InFlightCandidate => ({
	traceId: "a".repeat(32),
	spanId,
	name: "chat",
	kind: "3",
	statusCode: "1",
	startTime: "t",
	serviceName: "svc",
	attributes: {},
	resourceAttributes: {},
	prompt: `prompt ${spanId}`,
	response: `response ${spanId}`,
});

type Deferred = { job: InFlightJob; resolve: (r: JobResult) => void };

function setup(over: Partial<ConstructorParameters<typeof InFlightBuffer>[0]> = {}) {
	let now = 0;
	const started: Deferred[] = [];
	const recorded: Array<{ tenantId: string; spanId: string; outcome: string; reason: string }> = [];
	const buffer = new InFlightBuffer({
		maxQueued: 10,
		maxQueuedPerTenant: 5,
		workers: 2,
		perTenantConcurrency: 1,
		maxAgeMs: 1_000,
		perMinute: () => 100,
		tickMs: 0,
		now: () => now,
		run: (job) => new Promise<JobResult>((resolve) => started.push({ job, resolve })),
		record: (tenantId, ref, outcome, reason) => recorded.push({ tenantId, spanId: ref.spanId, outcome, reason }),
		...over,
	});
	return { buffer, started, recorded, advance: (ms: number) => (now += ms) };
}

const flush = () => new Promise((r) => setImmediate(r));

it("runs a job, records the outcome, and lets the content go", async () => {
	const { buffer, started, recorded } = setup();
	const c = candidate("0000000000000001");
	expect(buffer.offer("t1", c)).toBe(true);
	expect(started).toHaveLength(1);
	expect(started[0].job.candidate?.prompt).toBe("prompt 0000000000000001");
	started[0].resolve({ outcome: "evaluated", reason: "judged" });
	await flush();
	expect(started[0].job.candidate).toBeNull();
	expect(recorded).toEqual([{ tenantId: "t1", spanId: "0000000000000001", outcome: "evaluated", reason: "judged" }]);
	expect(buffer.stats()).toMatchObject({ queued: 0, running: 0, evaluated: 1 });
});

it("keeps one tenant to its concurrency while another tenant runs", () => {
	const { buffer, started } = setup();
	buffer.offer("t1", candidate("0000000000000001"));
	buffer.offer("t1", candidate("0000000000000002"));
	buffer.offer("t2", candidate("0000000000000003"));
	expect(started.map((d) => d.job.tenantId)).toEqual(["t1", "t2"]);
	expect(buffer.stats()).toMatchObject({ queued: 1, running: 2 });
});

it("refuses when full without waiting, counted as expired (backpressure)", () => {
	const { buffer, recorded } = setup({ workers: 0 });
	for (let i = 0; i < 5; i += 1) expect(buffer.offer("t1", candidate(`000000000000000${i}`))).toBe(true);
	expect(buffer.offer("t1", candidate("00000000000000ff"))).toBe(false); // the tenant's share
	for (let i = 0; i < 5; i += 1) buffer.offer("t2", candidate(`00000000000001${i}0`));
	expect(buffer.offer("t3", candidate("00000000000000ee"))).toBe(false); // the whole buffer
	expect(recorded.filter((r) => r.reason === "queue_full").map((r) => r.spanId)).toEqual(["00000000000000ff", "00000000000000ee"]);
	expect(buffer.stats()).toMatchObject({ queued: 10, expired: 2, refused: 2 });
});

it("expires what waited too long, and the buffer is empty afterwards", () => {
	const { buffer, recorded, advance } = setup({ workers: 0 });
	buffer.offer("t1", candidate("0000000000000001"));
	advance(1_000);
	buffer.pump();
	expect(recorded).toEqual([{ tenantId: "t1", spanId: "0000000000000001", outcome: "expired", reason: "max_age" }]);
	expect(buffer.stats()).toMatchObject({ queued: 0, running: 0, expired: 1 });
});

it("holds a tenant at its per-minute cap until the window moves on", async () => {
	const { buffer, started, advance } = setup({ perMinute: () => 1, perTenantConcurrency: 5, maxAgeMs: 120_000 });
	buffer.offer("t1", candidate("0000000000000001"));
	buffer.offer("t1", candidate("0000000000000002"));
	expect(started).toHaveLength(1);
	started[0].resolve({ outcome: "evaluated", reason: "judged" });
	await flush();
	expect(started).toHaveLength(1);
	advance(60_000);
	buffer.pump();
	expect(started).toHaveLength(2);
});

it("lets everything waiting go on shutdown, and a job that throws counts as failed", async () => {
	const { buffer, recorded } = setup({ workers: 0 });
	buffer.offer("t1", candidate("0000000000000001"));
	expect(buffer.expireAll("shutdown")).toBe(1);
	expect(recorded[0]).toMatchObject({ outcome: "expired", reason: "shutdown" });
	expect(buffer.stats().queued).toBe(0);

	const throwing = setup({ run: () => Promise.reject(new Error("boom")) });
	throwing.buffer.offer("t1", candidate("0000000000000009"));
	await flush();
	expect(throwing.recorded).toEqual([{ tenantId: "t1", spanId: "0000000000000009", outcome: "failed", reason: "error" }]);
});
