import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { zonedMidnight } from "@/lib/budgets/period";
import { isValidTimeZone } from "@/lib/timezone";
import { financeLedger, type FinanceLedger } from "@/lib/platform/finance/ledger";
import { allocate, type LedgerInput } from "@/lib/platform/finance/chargeback/allocate";
import { ChargebackError, chargebackMode, targetsOf, type ChargebackCaller } from "@/lib/platform/finance/chargeback/store";
import { isAllocationMethod, isCostCentreKind, type ChargebackStatement, type CostCentreKind } from "@/lib/platform/finance/chargeback/shared";
import { consoleLog } from "@/utils/log";

// SHIELD: chargeback — a month's statement for the whole organisation.
//
// The figure it splits is the cost ledger of every environment of every
// project (financeLedger, the one function Finance, Home and Costs read), for
// the calendar month in the organisation's zone, added up. Nothing here reads
// spend any other way. An environment whose ledger cannot be read is named in
// `skipped` and is in no figure, rather than silently counted as zero.

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const MAX_ENVIRONMENTS = 50;
const CONCURRENCY = 3;

export type LedgerReader = (tenantId: string, window: { start: Date; end: Date }, zone: string) => Promise<FinanceLedger>;

/** The month's window in the zone; a month not yet over ends now. */
export function monthWindow(month: string, zone: string, now: Date): { start: Date; end: Date; monthToDate: boolean } {
	const match = MONTH.exec(month);
	if (!match) throw new ChargebackError(getMessage().CHARGEBACK_INVALID_MONTH, 400);
	const year = Number(match[1]);
	const mon = Number(match[2]);
	const start = zonedMidnight(year, mon, 1, zone);
	const next = zonedMidnight(mon === 12 ? year + 1 : year, mon === 12 ? 1 : mon + 1, 1, zone);
	if (start.getTime() > now.getTime()) throw new ChargebackError(getMessage().CHARGEBACK_FUTURE_MONTH, 400);
	const monthToDate = next.getTime() > now.getTime();
	return { start, end: monthToDate ? now : next, monthToDate };
}

async function inBatches<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = [];
	for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(work))));
	return out;
}

export type EnvironmentLedgers = { ledgers: LedgerInput[]; skipped: ChargebackStatement["skipped"] };

/**
 * SHIELD: every environment's ledger in the organisation for a window, read a
 * few at a time; an environment past the limit or whose ledger cannot be read
 * is named in `skipped`. The statement adds these up for a month; Costs →
 * Repositories groups them per project for its own window.
 */
export async function readEnvironmentLedgers(
	organisationId: string,
	window: { start: Date; end: Date },
	zone: string,
	readLedger: LedgerReader
): Promise<EnvironmentLedgers> {
	const m = getMessage();
	const configs = await prisma.databaseConfig.findMany({
		where: { project: { organisationId } },
		select: { id: true, environment: true, projectId: true, project: { select: { name: true } } },
		orderBy: [{ createdAt: "asc" }],
	});
	const skipped: ChargebackStatement["skipped"] = [];
	const included = configs.slice(0, MAX_ENVIRONMENTS);
	for (const c of configs.slice(MAX_ENVIRONMENTS)) {
		skipped.push({ tenantId: c.id, projectName: c.project?.name ?? "", environment: c.environment, reason: m.CHARGEBACK_SKIPPED_LIMIT(MAX_ENVIRONMENTS) });
	}
	const read = await inBatches(included, CONCURRENCY, async (c) => {
		try {
			const ledger = await readLedger(c.id, { start: window.start, end: window.end }, zone);
			return { ok: true as const, input: { tenantId: c.id, projectId: c.projectId, projectName: c.project?.name ?? "", environment: c.environment, ledger } satisfies LedgerInput };
		} catch (err) {
			consoleLog(`Chargeback ledger for ${c.id} not read: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			return { ok: false as const, skip: { tenantId: c.id, projectName: c.project?.name ?? "", environment: c.environment, reason: m.CHARGEBACK_SKIPPED_UNREADABLE } };
		}
	});
	const ledgers: LedgerInput[] = [];
	for (const r of read) {
		if (r.ok) ledgers.push(r.input);
		else skipped.push(r.skip);
	}
	return { ledgers, skipped };
}

export async function chargebackStatement(
	caller: ChargebackCaller,
	month: string,
	options: { now?: Date; readLedger?: LedgerReader } = {}
): Promise<ChargebackStatement> {
	const m = getMessage();
	const now = options.now ?? new Date();
	const readLedger: LedgerReader = options.readLedger ?? ((tenantId, window, zone) => financeLedger(tenantId, window, zone));
	const org = await prisma.organisation.findUnique({ where: { id: caller.organisationId }, select: { timezone: true } });
	const zone = isValidTimeZone(org?.timezone) ? org!.timezone! : "UTC";
	const window = monthWindow(month, zone, now);

	const [{ ledgers, skipped }, centres, mappings, rules, mode] = await Promise.all([
		readEnvironmentLedgers(caller.organisationId, window, zone, readLedger),
		prisma.costCentre.findMany({ where: { organisationId: caller.organisationId }, select: { id: true, name: true, code: true } }),
		prisma.costCentreMapping.findMany({ where: { organisationId: caller.organisationId }, select: { kind: true, value: true, costCentreId: true } }),
		prisma.costAllocationRule.findMany({ where: { organisationId: caller.organisationId }, orderBy: [{ createdAt: "asc" }] }),
		chargebackMode(caller.organisationId),
	]);

	const result = allocate({
		ledgers,
		costCentres: centres,
		mappings: mappings.filter((x) => isCostCentreKind(x.kind)).map((x) => ({ kind: x.kind as CostCentreKind, value: x.value, costCentreId: x.costCentreId })),
		rules: rules
			.filter((r) => isAllocationMethod(r.method))
			.map((r) => ({ id: r.id, name: r.name, projectId: r.projectId, method: r.method as "even" | "usage" | "fixed", targets: targetsOf(r.targets), enabled: r.enabled })),
	});

	const currencies = Array.from(new Set(ledgers.flatMap((l) => [l.ledger.currency, ...l.ledger.otherCurrencies])));
	const currency = currencies.includes("USD") || !currencies.length ? "USD" : currencies[0];
	const notes = [...result.notes];
	if (window.monthToDate) notes.unshift(m.CHARGEBACK_NOTE_MONTH_TO_DATE);
	if (result.estimated > 0) notes.push(m.CHARGEBACK_NOTE_ESTIMATED);
	return {
		month,
		window: { start: window.start.toISOString(), end: window.end.toISOString(), zone },
		monthToDate: window.monthToDate,
		mode,
		currency,
		otherCurrencies: currencies.filter((c) => c !== currency),
		...result,
		notes,
		skipped,
		generatedAt: now.toISOString(),
	};
}
