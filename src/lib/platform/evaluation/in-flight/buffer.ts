import type { InFlightCandidate, InFlightRef } from "@/lib/platform/evaluation/in-flight/select";
import { refOf } from "@/lib/platform/evaluation/in-flight/select";

// SHIELD: in-flight evaluation — the buffer.
//
// Content waiting to be judged is held here, in this process's memory and
// nowhere else, for at most maxAgeMs. It is never written anywhere: when the
// judge has answered, when the content is too old, when the buffer is full,
// or when the process stops, the job's content is let go and only the outcome
// is recorded (coverage.ts). A restart or a second replica loses what was
// waiting, and that is the trade: content is never stored to be evaluated.
//
// Ingest is never held up. offer() is synchronous and constant time; when the
// buffer (or the tenant's share of it) is full the new job is refused and
// recorded as expired before evaluation. A small pool of workers takes jobs
// in arrival order, at most `perTenantConcurrency` at once for one tenant and
// at most `perMinute(tenant)` judge calls a minute for it; a job whose tenant
// is at its limit waits its turn, and expires if that takes too long.

export type JobOutcome = "evaluated" | "failed" | "expired" | "capped";

export type JobResult = { outcome: Exclude<JobOutcome, "expired">; reason: string };

export type InFlightJob = {
	tenantId: string;
	ref: InFlightRef;
	enqueuedAt: number;
	/** The content. Null once the job is finished, whatever the outcome. */
	candidate: InFlightCandidate | null;
};

export type BufferOptions = {
	maxQueued: number;
	maxQueuedPerTenant: number;
	workers: number;
	perTenantConcurrency: number;
	maxAgeMs: number;
	perMinute: (tenantId: string) => number;
	run: (job: InFlightJob & { candidate: InFlightCandidate }) => Promise<JobResult>;
	record: (tenantId: string, ref: InFlightRef, outcome: JobOutcome, reason: string) => void;
	now?: () => number;
	/** How often waiting jobs are looked at again; 0 turns the timer off (tests drive pump()). */
	tickMs?: number;
};

export type BufferStats = {
	queued: number;
	running: number;
	offered: number;
	evaluated: number;
	failed: number;
	expired: number;
	capped: number;
	/** Of `expired`: refused because the buffer was full. */
	refused: number;
};

const MINUTE_MS = 60_000;

export class InFlightBuffer {
	private readonly queue: InFlightJob[] = [];
	private readonly runningByTenant = new Map<string, number>();
	private readonly queuedByTenant = new Map<string, number>();
	private readonly callsByTenant = new Map<string, number[]>();
	private running = 0;
	private timer: ReturnType<typeof setInterval> | null = null;
	private readonly counts: Omit<BufferStats, "queued" | "running"> = { offered: 0, evaluated: 0, failed: 0, expired: 0, capped: 0, refused: 0 };

	constructor(private readonly options: BufferOptions) {}

	private now(): number {
		return this.options.now ? this.options.now() : Date.now();
	}

	stats(): BufferStats {
		return { queued: this.queue.length, running: this.running, ...this.counts };
	}

	/** Takes a job, or refuses it (recorded as expired) when full. Never waits. */
	offer(tenantId: string, candidate: InFlightCandidate): boolean {
		this.counts.offered += 1;
		const ref = refOf(candidate);
		const tenantQueued = this.queuedByTenant.get(tenantId) || 0;
		if (this.queue.length >= this.options.maxQueued || tenantQueued >= this.options.maxQueuedPerTenant) {
			this.counts.expired += 1;
			this.counts.refused += 1;
			this.safeRecord(tenantId, ref, "expired", "queue_full");
			return false;
		}
		this.queue.push({ tenantId, ref, enqueuedAt: this.now(), candidate });
		this.queuedByTenant.set(tenantId, tenantQueued + 1);
		this.ensureTimer();
		this.pump();
		return true;
	}

	/** Lets every waiting job go, recorded as expired: on shutdown. */
	expireAll(reason: string): number {
		const jobs = this.queue.splice(0, this.queue.length);
		for (const job of jobs) this.finishExpired(job, reason);
		this.queuedByTenant.clear();
		this.stopTimerIfIdle();
		return jobs.length;
	}

	/** Expires jobs past their age and starts what may start. */
	pump(): void {
		const now = this.now();
		for (let i = this.queue.length - 1; i >= 0; i -= 1) {
			const job = this.queue[i];
			if (now - job.enqueuedAt >= this.options.maxAgeMs) {
				this.queue.splice(i, 1);
				this.decQueued(job.tenantId);
				this.finishExpired(job, "max_age");
			}
		}
		while (this.running < this.options.workers) {
			const index = this.queue.findIndex((job) => this.mayStart(job.tenantId, now));
			if (index < 0) break;
			const [job] = this.queue.splice(index, 1);
			this.decQueued(job.tenantId);
			this.start(job, now);
		}
		this.stopTimerIfIdle();
	}

	private mayStart(tenantId: string, now: number): boolean {
		if ((this.runningByTenant.get(tenantId) || 0) >= this.options.perTenantConcurrency) return false;
		const calls = (this.callsByTenant.get(tenantId) || []).filter((t) => now - t < MINUTE_MS);
		this.callsByTenant.set(tenantId, calls);
		return calls.length < Math.max(0, this.options.perMinute(tenantId));
	}

	private start(job: InFlightJob, now: number): void {
		if (!job.candidate) return;
		this.running += 1;
		this.runningByTenant.set(job.tenantId, (this.runningByTenant.get(job.tenantId) || 0) + 1);
		this.callsByTenant.get(job.tenantId)?.push(now);
		let result: Promise<JobResult>;
		try {
			// The job itself, not a copy, so letting its content go below reaches the runner's reference too.
			result = this.options.run(job as InFlightJob & { candidate: InFlightCandidate });
		} catch {
			result = Promise.resolve({ outcome: "failed", reason: "error" });
		}
		result
			.catch((): JobResult => ({ outcome: "failed", reason: "error" }))
			.then((r) => {
				// The content goes whatever happened.
				job.candidate = null;
				this.running -= 1;
				const left = (this.runningByTenant.get(job.tenantId) || 1) - 1;
				if (left > 0) this.runningByTenant.set(job.tenantId, left);
				else this.runningByTenant.delete(job.tenantId);
				this.counts[r.outcome] += 1;
				this.safeRecord(job.tenantId, job.ref, r.outcome, r.reason);
				this.pump();
			});
	}

	private finishExpired(job: InFlightJob, reason: string): void {
		job.candidate = null;
		this.counts.expired += 1;
		this.safeRecord(job.tenantId, job.ref, "expired", reason);
	}

	private decQueued(tenantId: string): void {
		const left = (this.queuedByTenant.get(tenantId) || 1) - 1;
		if (left > 0) this.queuedByTenant.set(tenantId, left);
		else this.queuedByTenant.delete(tenantId);
	}

	private safeRecord(tenantId: string, ref: InFlightRef, outcome: JobOutcome, reason: string): void {
		try {
			this.options.record(tenantId, ref, outcome, reason);
		} catch {
			// Recording an outcome never fails the buffer.
		}
	}

	private ensureTimer(): void {
		const tick = this.options.tickMs ?? 1000;
		if (this.timer || tick <= 0) return;
		this.timer = setInterval(() => this.pump(), tick);
		(this.timer as { unref?: () => void }).unref?.();
	}

	private stopTimerIfIdle(): void {
		if (this.timer && this.queue.length === 0) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}
}
