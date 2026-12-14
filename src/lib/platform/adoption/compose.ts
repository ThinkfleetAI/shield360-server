import getMessage from "@/constants/messages";
import { seatWindowCost, subscriptionsMatching, type TenantSubscription } from "@/lib/platform/collector/cost";
import type { FinanceLedger } from "@/lib/platform/finance/ledger";
import { ROI_ACTION_TYPES, type MinutesPerAction, type RoiActionType } from "@/lib/platform/adoption/assumptions";

// SHIELD: adoption & ROI — who uses which AI app, how often and how deeply,
// against the seats paid for, and what the time saved is estimated at.
//
// Pure: the reads (read.ts) hand it rows and it joins them. Three kinds of
// figure, never mixed:
//
//   counts      people active, responses, actions, days — from the collector
//               and activity provenance;
//   money       read from the shared ledger (finance/ledger.ts) or priced by
//               the function the ledger's seat lines use (seatWindowCost), so
//               every amount here is one the Finance page can show;
//   estimates   time saved = counted work × minutes an administrator set,
//               and its value at the AI-code hourly rate. Labelled estimates,
//               shown with their assumptions, and never added to spend.
//
// Every figure has an entry in `trail`: the formula in words, its inputs and
// where they came from, so an export can be rebuilt by hand.
//
// People are counted, never listed: the report holds no names.

export type AdoptionSource = "tool" | "browser";

/** One person's use of one app (and plan) in the window. */
export type UsageRow = { source: AdoptionSource; app: string; plan: string; user: string; activity: number; days: number };
/** Distinct people per app: in the last 7 and 30 days to the window's end, and in the window before. */
export type AppStatsRow = { source: AdoptionSource; app: string; wau: number; mau: number; previous: number };
export type OverallStats = { wau: number; mau: number; previous: number };
export type DailyAppRow = { day: string; source: AdoptionSource; app: string; users: number };
export type DailyRow = { day: string; users: number };
/** Agents' actions by person, agent and type (activity provenance). */
export type ActionRow = { person: string; agent: string; actionType: string; actions: number };

export type TrailBasis = "count" | "billed" | "estimate" | "assumption";
export type TrailEntry = { figure: string; value: string; formula: string; inputs: string; source: string; basis: TrailBasis };

export type AdoptionApp = {
	key: string;
	label: string;
	source: AdoptionSource;
	activeUsers: number;
	previousActiveUsers: number;
	/** Average people active a day over the window. */
	dau: number;
	wau: number;
	mau: number;
	/** dau / mau: how many of a month's people use it on a given day. */
	stickiness: number | null;
	/** Responses (tools) or hours (browser). */
	activity: number;
	activeDaysPerUser: number | null;
	activityPerUser: number | null;
	/** People active each day of the window. */
	trend: number[];
	hoursSaved: number;
};

export type AdoptionSeats = {
	subscriptionId: string;
	name: string;
	vendor: string;
	plan: string;
	seatsPurchased: number;
	seatsHeld: number;
	activeHolders: number;
	/** Seats paid for and unused in the window: held by someone inactive, or not held at all. */
	unusedSeats: number;
	adoptionRate: number | null;
	seatCost: number;
	unusedSeatCost: number;
	costPerActiveUser: number | null;
	detail: string;
};

export type AdoptionDepartment = {
	department: string;
	/** People the directory lists in it, or null without a directory. */
	people: number | null;
	activeUsers: number;
	adoptionRate: number | null;
	responses: number;
	activeDaysPerUser: number | null;
	/** The ledger's amount for the department, or null when the ledger splits nothing by department. */
	cost: number | null;
	costEstimated: number | null;
	costPerActiveUser: number | null;
	hoursSaved: number;
};

export type AdoptionUseCase = {
	actionType: RoiActionType | string;
	actions: number;
	people: number;
	/** The administrator's minutes for it, or null when none are set. */
	minutes: number | null;
	hoursSaved: number;
};

export type AdoptionReport = {
	window: { start: string; end: string; days: number };
	currency: string;
	totals: {
		activeUsers: number;
		previousActiveUsers: number;
		dau: number;
		wau: number;
		mau: number;
		licensedSeats: number;
		activeSeatHolders: number;
		adoptionRate: number | null;
		unusedSeats: number;
		unusedSeatCost: number;
		seatCost: number;
		/** The ledger's total for the window: billed, plus usage priced by Shield360 where no bill is connected. */
		spend: number;
		/** The part of `spend` that is an estimate. */
		spendEstimated: number;
		costPerActiveUser: number | null;
	};
	trend: { day: string; activeUsers: number }[];
	apps: AdoptionApp[];
	seats: AdoptionSeats[];
	departments: AdoptionDepartment[];
	useCases: AdoptionUseCase[];
	roi: {
		/** At least one minutes assumption is set. */
		configured: boolean;
		hoursSaved: number;
		/** hoursSaved × hourly rate; null when no rate is set. An estimate, never spend. */
		valueEstimate: number | null;
		hourlyRate: number;
		minutesPerAction: MinutesPerAction;
		assumptionsUpdatedAt: string | null;
	};
	provenance: { recording: boolean; actions: number };
	directoryConnected: boolean;
	trail: TrailEntry[];
	checks: { seatsMatchLedger: boolean };
};

export type ComposeInput = {
	window: { start: Date; end: Date };
	usage: UsageRow[];
	appStats: AppStatsRow[];
	overall: OverallStats;
	daily: DailyAppRow[];
	dailyOverall: DailyRow[];
	actions: ActionRow[];
	subscriptions: TenantSubscription[];
	/** Directory people: user name → department ("" when the directory has none for them). */
	directory: Map<string, { department: string; upn?: string }>;
	/** The department label for people the directory does not know (the spend report's). */
	notInDirectory: string;
	ledger: Pick<FinanceLedger, "total" | "estimated" | "currency" | "byDepartment" | "parts">;
	assumptions: { minutesPerAction: MinutesPerAction; updatedAt: string | null };
	hourlyRate: number;
	recording: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const round = (v: number, places = 2) => {
	const f = 10 ** places;
	return Math.round((Number(v) || 0) * f) / f;
};
const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);
const appKey = (source: AdoptionSource, app: string) => `${source}:${app.toLowerCase()}`;

/** The window's days, as yyyy-mm-dd in UTC, first to last. */
export function windowDays(window: { start: Date; end: Date }): string[] {
	const days: string[] = [];
	const first = Date.UTC(window.start.getUTCFullYear(), window.start.getUTCMonth(), window.start.getUTCDate());
	for (let t = first; t <= window.end.getTime() && days.length < 400; t += DAY_MS) days.push(new Date(t).toISOString().slice(0, 10));
	return days.length ? days : [window.start.toISOString().slice(0, 10)];
}

export function composeAdoption(input: ComposeInput): AdoptionReport {
	const m = getMessage();
	const money = (v: number) => m.ADOPTION_MONEY(v, input.ledger.currency);
	const days = windowDays(input.window);
	const dayIndex = new Map(days.map((d, i) => [d, i]));
	const minutes = input.assumptions.minutesPerAction;
	const minutesFor = (type: string): number => (minutes as Record<string, number | undefined>)[type] ?? 0;
	const trail: TrailEntry[] = [];

	// People, by the name the collector reported; a person named by email is
	// the directory person with that sign-in name, as on the Executive page.
	const byEmail = new Map<string, string>();
	const lowerDirectory = new Map<string, { department: string }>();
	for (const [name, entry] of Array.from(input.directory.entries())) {
		lowerDirectory.set(name.toLowerCase(), entry);
		if (entry.upn && entry.upn.includes("@")) byEmail.set(entry.upn.toLowerCase(), name);
	}
	const directoryConnected = input.directory.size > 0;
	const departmentOf = (user: string): string => {
		const name = user.includes("@") ? byEmail.get(user.toLowerCase()) || user : user;
		const entry = input.directory.get(name) || lowerDirectory.get(name.toLowerCase());
		return entry?.department || input.notInDirectory;
	};

	// --- Apps -------------------------------------------------------------
	const apps = new Map<string, AdoptionApp & { users: Set<string>; dayTotal: number }>();
	const app = (source: AdoptionSource, name: string) => {
		const key = appKey(source, name);
		let row = apps.get(key);
		if (!row) {
			row = {
				key,
				label: name,
				source,
				activeUsers: 0,
				previousActiveUsers: 0,
				dau: 0,
				wau: 0,
				mau: 0,
				stickiness: null,
				activity: 0,
				activeDaysPerUser: null,
				activityPerUser: null,
				trend: days.map(() => 0),
				hoursSaved: 0,
				users: new Set(),
				dayTotal: 0,
			};
			apps.set(key, row);
		}
		return row;
	};
	const userDays = new Map<string, number>();
	for (const row of input.usage) {
		const a = app(row.source, row.app);
		a.users.add(row.user.toLowerCase());
		// Browser activity arrives in seconds; it is shown in hours.
		a.activity += row.source === "browser" ? row.activity / 3600 : row.activity;
		const key = `${a.key}\u0000${row.user.toLowerCase()}`;
		userDays.set(key, Math.max(userDays.get(key) ?? 0, row.days));
	}
	for (const [key, d] of Array.from(userDays.entries())) {
		const a = apps.get(key.split("\u0000")[0]);
		if (a) a.dayTotal += d;
	}
	for (const s of input.appStats) {
		const a = app(s.source, s.app);
		a.wau = s.wau;
		a.mau = s.mau;
		a.previousActiveUsers = s.previous;
	}
	for (const d of input.daily) {
		const i = dayIndex.get(d.day);
		if (i !== undefined) app(d.source, d.app).trend[i] = d.users;
	}

	// --- Overall ----------------------------------------------------------
	const everyone = new Set<string>();
	const responsesByUser = new Map<string, number>();
	for (const row of input.usage) {
		everyone.add(row.user.toLowerCase());
		if (row.source === "tool") responsesByUser.set(row.user, (responsesByUser.get(row.user) ?? 0) + row.activity);
	}
	const trend = days.map((day) => ({ day, activeUsers: 0 }));
	for (const d of input.dailyOverall) {
		const i = dayIndex.get(d.day);
		if (i !== undefined) trend[i].activeUsers = d.users;
	}
	const dau = round(trend.reduce((n, d) => n + d.activeUsers, 0) / days.length, 1);

	// --- ROI: counted work × the administrator's minutes --------------------
	const useCases = new Map<string, { actions: number; people: Set<string> }>();
	const caseFor = (type: string) => {
		let row = useCases.get(type);
		if (!row) useCases.set(type, (row = { actions: 0, people: new Set() }));
		return row;
	};
	const hoursByDepartment = new Map<string, number>();
	const addDepartmentHours = (user: string, hours: number) => {
		if (!hours) return;
		const dept = departmentOf(user);
		hoursByDepartment.set(dept, (hoursByDepartment.get(dept) ?? 0) + hours);
	};
	for (const row of input.usage) {
		if (row.source !== "tool" || !row.activity) continue;
		const uc = caseFor("ai_response");
		uc.actions += row.activity;
		uc.people.add(row.user.toLowerCase());
		const hours = (row.activity * minutesFor("ai_response")) / 60;
		app(row.source, row.app).hoursSaved += hours;
		addDepartmentHours(row.user, hours);
	}
	let provenanceActions = 0;
	for (const row of input.actions) {
		provenanceActions += row.actions;
		const uc = caseFor(row.actionType);
		uc.actions += row.actions;
		if (row.person) uc.people.add(row.person.toLowerCase());
		const hours = (row.actions * minutesFor(row.actionType)) / 60;
		if (row.agent) app("tool", row.agent).hoursSaved += hours;
		if (row.person) addDepartmentHours(row.person, hours);
	}
	const useCaseRows: AdoptionUseCase[] = Array.from(useCases.entries())
		.map(([actionType, row]) => {
			const mins = minutesFor(actionType);
			return { actionType, actions: row.actions, people: row.people.size, minutes: mins > 0 ? mins : null, hoursSaved: round((row.actions * mins) / 60, 1) };
		})
		.sort((a, b) => b.actions - a.actions);
	const hoursSaved = round(
		useCaseRows.reduce((n, u) => n + u.hoursSaved, 0),
		1
	);
	const configured = ROI_ACTION_TYPES.some((type) => minutesFor(type) > 0);
	const valueEstimate = input.hourlyRate > 0 ? round(hoursSaved * input.hourlyRate) : null;

	// --- Seats: who holds one, who used it, what it cost --------------------
	const activeByTool = input.usage.map((row) => ({ tool: row.app, plan: row.plan, user: row.user.toLowerCase() }));
	const seats: AdoptionSeats[] = input.subscriptions.map((s) => {
		const cost = seatWindowCost(s, input.window);
		const active = new Set<string>();
		for (const row of activeByTool) if (s.seatUsers.has(row.user) && subscriptionsMatching({ tool: row.tool, plan: row.plan }, [s]).length) active.add(row.user);
		const held = s.seatUsers.size;
		const paidFor = Math.max(s.seatsPurchased, held);
		const idleHolderCost = Array.from(cost.byUser.entries())
			.filter(([user]) => !active.has(user))
			.reduce((n, [, v]) => n + v, 0);
		const unusedSeatCost = round(cost.unassigned + idleHolderCost);
		return {
			subscriptionId: s.id,
			name: s.name,
			vendor: s.vendor,
			plan: s.plan,
			seatsPurchased: s.seatsPurchased,
			seatsHeld: held,
			activeHolders: active.size,
			unusedSeats: Math.max(paidFor - active.size, 0),
			adoptionRate: ratio(active.size, paidFor),
			seatCost: round(cost.total),
			unusedSeatCost,
			costPerActiveUser: active.size ? round(cost.total / active.size) : null,
			detail: m.ADOPTION_SEAT_DETAIL(paidFor, held, active.size, money(s.seatCostMonthly), money(round(cost.unassigned)), money(round(idleHolderCost))),
		};
	});
	const seatCost = round(seats.reduce((n, s) => n + s.seatCost, 0));
	const ledgerSeats = input.ledger.parts.find((p) => p.key === "seats")?.amount ?? 0;
	const licensedSeats = seats.reduce((n, s) => n + Math.max(s.seatsPurchased, s.seatsHeld), 0);
	const activeSeatHolders = seats.reduce((n, s) => n + s.activeHolders, 0);
	const unusedSeats = seats.reduce((n, s) => n + s.unusedSeats, 0);
	const unusedSeatCost = round(seats.reduce((n, s) => n + s.unusedSeatCost, 0));

	// --- Departments --------------------------------------------------------
	const headcount = new Map<string, number>();
	for (const entry of Array.from(input.directory.values())) if (entry.department) headcount.set(entry.department, (headcount.get(entry.department) ?? 0) + 1);
	const deptUsers = new Map<string, Set<string>>();
	const deptResponses = new Map<string, number>();
	const deptDays = new Map<string, number>();
	// A person's active days: the most any one app saw them (two apps the same day are one day).
	const seenUserDays = new Map<string, { dept: string; days: number }>();
	for (const row of input.usage) {
		const dept = departmentOf(row.user);
		const users = deptUsers.get(dept) ?? new Set<string>();
		users.add(row.user.toLowerCase());
		deptUsers.set(dept, users);
		if (row.source === "tool") deptResponses.set(dept, (deptResponses.get(dept) ?? 0) + row.activity);
		const key = row.user.toLowerCase();
		const seen = seenUserDays.get(key);
		seenUserDays.set(key, { dept: seen?.dept ?? dept, days: Math.max(seen?.days ?? 0, row.days) });
	}
	for (const { dept, days: d } of Array.from(seenUserDays.values())) deptDays.set(dept, (deptDays.get(dept) ?? 0) + d);
	const ledgerByDept = new Map(input.ledger.byDepartment.map((row) => [row.key, row]));
	const deptNames = new Set<string>([...Array.from(deptUsers.keys()), ...Array.from(hoursByDepartment.keys())]);
	const departments: AdoptionDepartment[] = Array.from(deptNames)
		.map((department) => {
			const active = deptUsers.get(department)?.size ?? 0;
			const people = directoryConnected && department !== input.notInDirectory ? headcount.get(department) ?? null : null;
			const ledgerRow = ledgerByDept.get(department);
			const cost = input.ledger.byDepartment.length ? round(ledgerRow?.amount ?? 0) : null;
			return {
				department,
				people,
				activeUsers: active,
				adoptionRate: people ? Math.min(1, active / people) : null,
				responses: deptResponses.get(department) ?? 0,
				activeDaysPerUser: active ? round((deptDays.get(department) ?? 0) / active, 1) : null,
				cost,
				costEstimated: cost === null ? null : round(ledgerRow?.estimated ?? 0),
				costPerActiveUser: cost !== null && active ? round(cost / active) : null,
				hoursSaved: round(hoursByDepartment.get(department) ?? 0, 1),
			};
		})
		.sort((a, b) => b.activeUsers - a.activeUsers || a.department.localeCompare(b.department));

	// --- Finish the apps ----------------------------------------------------
	const appRows: AdoptionApp[] = Array.from(apps.values())
		.map(({ users, dayTotal, ...a }) => {
			const activeUsers = users.size;
			const appDau = round(a.trend.reduce((n, v) => n + v, 0) / days.length, 1);
			return {
				...a,
				activeUsers,
				dau: appDau,
				stickiness: a.mau > 0 ? round(appDau / a.mau, 3) : null,
				activity: round(a.activity, 1),
				activeDaysPerUser: activeUsers ? round(dayTotal / activeUsers, 1) : null,
				activityPerUser: activeUsers ? round(a.activity / activeUsers, 1) : null,
				hoursSaved: round(a.hoursSaved, 1),
			};
		})
		.filter((a) => a.activeUsers > 0 || a.mau > 0 || a.hoursSaved > 0)
		.sort((a, b) => b.activeUsers - a.activeUsers || b.mau - a.mau || a.label.localeCompare(b.label));

	const activeUsers = everyone.size;
	const spend = round(input.ledger.total);
	const costPerActiveUser = activeUsers ? round(spend / activeUsers) : null;
	const end = input.window.end.toISOString().slice(0, 10);

	// --- The calculation trail ---------------------------------------------
	const t = m.ADOPTION_TRAIL;
	trail.push(
		{ figure: t.activeUsers, value: String(activeUsers), formula: t.activeUsersFormula, inputs: t.activeUsersInputs(input.usage.length), source: t.collectorSource, basis: "count" },
		{ figure: t.dau, value: String(dau), formula: t.dauFormula(days.length), inputs: t.dauInputs(trend.reduce((n, d) => n + d.activeUsers, 0)), source: t.collectorSource, basis: "count" },
		{ figure: t.wau, value: String(input.overall.wau), formula: t.wauFormula(end), inputs: "", source: t.collectorSource, basis: "count" },
		{ figure: t.mau, value: String(input.overall.mau), formula: t.mauFormula(end), inputs: "", source: t.collectorSource, basis: "count" },
		{
			figure: t.adoption,
			value: m.ADOPTION_PCT(ratio(activeSeatHolders, licensedSeats)),
			formula: t.adoptionFormula,
			inputs: t.adoptionInputs(activeSeatHolders, licensedSeats, seats.length),
			source: t.seatsSource,
			basis: "count",
		},
		{ figure: t.seatCost, value: money(seatCost), formula: t.seatCostFormula, inputs: t.seatCostInputs(money(ledgerSeats)), source: t.ledgerSource, basis: "billed" },
		{ figure: t.unusedSeatCost, value: money(unusedSeatCost), formula: t.unusedSeatCostFormula, inputs: t.unusedSeatCostInputs(unusedSeats), source: t.ledgerSource, basis: "billed" },
		{
			figure: t.spend,
			value: money(spend),
			formula: t.spendFormula,
			inputs: t.spendInputs(money(round(input.ledger.estimated))),
			source: t.ledgerSource,
			basis: input.ledger.estimated > 0 ? "estimate" : "billed",
		},
		{
			figure: t.costPerActiveUser,
			value: costPerActiveUser === null ? "—" : money(costPerActiveUser),
			formula: t.costPerActiveUserFormula,
			inputs: t.costPerActiveUserInputs(money(spend), activeUsers),
			source: t.ledgerSource,
			basis: input.ledger.estimated > 0 ? "estimate" : "billed",
		},
		{
			figure: t.hoursSaved,
			value: m.ADOPTION_HOURS(hoursSaved),
			formula: t.hoursSavedFormula,
			inputs: useCaseRows.filter((u) => u.minutes).map((u) => t.hoursSavedInput(m.ADOPTION_USE_CASE_LABEL(u.actionType), u.actions, u.minutes ?? 0)).join("; ") || t.noAssumptions,
			source: input.recording ? t.roiSourceWithProvenance : t.roiSourceWithoutProvenance,
			basis: "estimate",
		},
		{
			figure: t.valueEstimate,
			value: valueEstimate === null ? "—" : money(valueEstimate),
			formula: t.valueFormula,
			inputs: input.hourlyRate > 0 ? t.valueInputs(m.ADOPTION_HOURS(hoursSaved), money(input.hourlyRate)) : t.noHourlyRate,
			source: t.hourlyRateSource,
			basis: "estimate",
		}
	);
	for (const type of ROI_ACTION_TYPES) {
		const mins = minutesFor(type);
		if (mins > 0) trail.push({ figure: t.assumption(m.ADOPTION_USE_CASE_LABEL(type)), value: m.ADOPTION_MINUTES(mins), formula: t.assumptionFormula, inputs: input.assumptions.updatedAt ?? "", source: t.assumptionSource, basis: "assumption" });
	}
	for (const s of seats) trail.push({ figure: t.seatLine(s.name), value: money(s.seatCost), formula: t.seatLineFormula, inputs: s.detail, source: t.seatsSource, basis: "billed" });

	return {
		window: { start: input.window.start.toISOString(), end: input.window.end.toISOString(), days: days.length },
		currency: input.ledger.currency,
		totals: {
			activeUsers,
			previousActiveUsers: input.overall.previous,
			dau,
			wau: input.overall.wau,
			mau: input.overall.mau,
			licensedSeats,
			activeSeatHolders,
			adoptionRate: ratio(activeSeatHolders, licensedSeats),
			unusedSeats,
			unusedSeatCost,
			seatCost,
			spend,
			spendEstimated: round(input.ledger.estimated),
			costPerActiveUser,
		},
		trend,
		apps: appRows,
		seats: seats.sort((a, b) => b.unusedSeatCost - a.unusedSeatCost),
		departments,
		useCases: useCaseRows,
		roi: { configured, hoursSaved, valueEstimate, hourlyRate: input.hourlyRate, minutesPerAction: minutes, assumptionsUpdatedAt: input.assumptions.updatedAt },
		provenance: { recording: input.recording, actions: provenanceActions },
		directoryConnected,
		trail,
		checks: { seatsMatchLedger: Math.abs(seatCost - ledgerSeats) < 0.05 },
	};
}
