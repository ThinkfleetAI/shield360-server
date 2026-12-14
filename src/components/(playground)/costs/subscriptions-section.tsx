"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Pencil, Plus, Trash2, UserMinus, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import EntityLink from "@/components/(playground)/collector/entity-link";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import PlanLimits from "@/components/(playground)/costs/plan-limits";
import SeatSuggestions from "@/components/(playground)/costs/seat-suggestions";
import SubscriptionCharges, {
	SubscriptionChargeRow,
} from "@/components/(playground)/costs/subscription-charges";
import {
	OTHER_VENDOR,
	SUBSCRIPTION_CATALOG,
	catalogPlanFor,
	catalogVendor,
	planDefaults,
} from "@/lib/platform/collector/subscription-catalog";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";

// The plans an organisation pays for, and who holds a seat on each.
//
// This is what turns tokens into money. Usage a tool reports as
// subscription-authenticated costs nothing per token — the spend is the seat —
// so without these records the platform can say what was consumed but not what
// it cost, and everyone's usage shows up as "untracked".
//
// The vendor and plan are picked from the catalog, which fills in the tool
// names and plan values the collector reports. Typing those by hand was how a
// ChatGPT seat ended up covering nothing, because "codex" was never listed.

const CUSTOM_PLAN = "custom";

const selectClass =
	"h-9 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";

type Seat = { id: string; userName: string; displayName: string };

type Subscription = {
	id: string;
	name: string;
	vendor: string;
	plan: string;
	seatCostMonthly: number;
	currency: string;
	seatsPurchased: number;
	managedBy?: string | null;
	matchTools: string;
	matchPlans: string;
	seats: Seat[];
	charges?: SubscriptionChargeRow[];
	monthlyCost: number;
};

type SpendGroup = { userName?: string; label?: string; coverage?: string };
type SpendReport = { groups?: SpendGroup[] };

const BLANK = {
	name: "",
	vendor: "anthropic",
	/** The catalog plan picked, or CUSTOM_PLAN when the fields are typed. */
	planKey: "",
	plan: "",
	seatCostMonthly: "",
	seatsPurchased: "1",
	matchTools: "",
	matchPlans: "",
};

type Draft = typeof BLANK;

/** A draft for a vendor, with the first catalog plan filled in when there is one. */
function draftForVendor(vendor: string): Draft {
	const known = catalogVendor(vendor);
	if (!known) return { ...BLANK, vendor: vendor || OTHER_VENDOR, planKey: CUSTOM_PLAN };
	return withPlan({ ...BLANK, vendor }, known.plans[0].key);
}

/** The draft with a catalog plan applied: every collector-facing field spelled the catalog's way. */
function withPlan(draft: Draft, planKey: string): Draft {
	if (planKey === CUSTOM_PLAN) return { ...draft, planKey, plan: "", matchTools: "", matchPlans: "" };
	const defaults = planDefaults(draft.vendor, planKey);
	if (!defaults) return { ...draft, planKey: CUSTOM_PLAN };
	return { ...draft, planKey, ...defaults };
}

function money(value: number, currency: string) {
	return `${currency === "USD" ? "$" : ""}${value.toLocaleString(undefined, {
		maximumFractionDigits: 2,
	})}`;
}

export default function SubscriptionsSection() {
	const m = getMessage();
	const list = useFetchWrapper<Subscription[]>();
	const people = useFetchWrapper<SpendReport[]>();
	const mutate = useFetchWrapper();
	const [draft, setDraft] = useState<Draft>(() => draftForVendor(BLANK.vendor));
	const [adding, setAdding] = useState(false);
	/** Whether the collector-facing match fields are shown for editing. */
	const [adjusting, setAdjusting] = useState(false);
	// "Add subscription" on a Shadow AI row arrives with the vendor it was about.
	const wantedVendor = useSearchParams().get("vendor");
	/** The subscription being edited, or null when the form is adding a new one. */
	const [editing, setEditing] = useState<string | null>(null);
	const [seatFor, setSeatFor] = useState<string | null>(null);
	const [seatName, setSeatName] = useState("");

	const load = useCallback(() => {
		list.fireRequest({
			requestType: "GET",
			url: "/api/subscriptions",
			failureCb: (err?: string) =>
				toast.error(err || m.CANNOT_CONNECT_TO_SERVER, { id: "subscriptions" }),
		});
		// People seen reporting usage, so a seat is a click rather than a guess
		// at someone's account name.
		people.fireRequest({
			body: JSON.stringify({
				dimension: "user",
				timeLimit: {
					start: new Date(Date.now() - 30 * 86400000).toISOString(),
					end: new Date().toISOString(),
				},
			}),
			requestType: "POST",
			url: "/api/visibility/spend",
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		load();
	}, [load]);

	useEffect(() => {
		if (!wantedVendor) return;
		setEditing(null);
		setDraft(draftForVendor(wantedVendor));
		setAdjusting(false);
		setAdding(true);
	}, [wantedVendor]);

	const observedPeople = Array.from(
		new Set(
			(Array.isArray(people.data) ? people.data[0]?.groups || [] : [])
				.map((group) => group.userName || group.label || "")
				.filter(Boolean)
		)
	);

	const save = useCallback(() => {
		const { planKey: _planKey, ...fields } = draft;
		mutate.fireRequest({
			body: JSON.stringify({
				...fields,
				seatCostMonthly: Number(draft.seatCostMonthly) || 0,
				seatsPurchased: Number(draft.seatsPurchased) || 0,
			}),
			requestType: editing ? "PUT" : "POST",
			url: editing ? `/api/subscriptions/${editing}` : "/api/subscriptions",
			successCb: () => {
				toast.success(editing ? "Subscription updated." : "Subscription added.", {
					id: "subscriptions",
				});
				setDraft(draftForVendor(BLANK.vendor));
				setAdding(false);
				setEditing(null);
				load();
			},
			failureCb: (err?: string) =>
				toast.error(err || m.CANNOT_CONNECT_TO_SERVER, { id: "subscriptions" }),
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [draft, editing, load]);

	const edit = useCallback((subscription: Subscription) => {
		const known = catalogPlanFor(subscription.vendor, subscription.plan);
		setDraft({
			name: subscription.name,
			vendor: catalogVendor(subscription.vendor) ? subscription.vendor : OTHER_VENDOR,
			planKey: known?.key ?? CUSTOM_PLAN,
			plan: subscription.plan,
			seatCostMonthly: String(subscription.seatCostMonthly),
			seatsPurchased: String(subscription.seatsPurchased),
			matchTools: subscription.matchTools,
			matchPlans: subscription.matchPlans,
		});
		setEditing(subscription.id);
		setAdjusting(false);
		setAdding(true);
	}, []);

	const remove = useCallback(
		(id: string) => {
			mutate.fireRequest({
				requestType: "DELETE",
				url: `/api/subscriptions/${id}`,
				successCb: () => {
					toast.success("Subscription removed.", { id: "subscriptions" });
					load();
				},
				failureCb: (err?: string) =>
					toast.error(err || m.CANNOT_CONNECT_TO_SERVER, { id: "subscriptions" }),
			});
		},
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[load]
	);

	const assign = useCallback(
		(subscriptionId: string, userName: string) => {
			if (!userName.trim()) return;
			mutate.fireRequest({
				body: JSON.stringify({ userName: userName.trim() }),
				requestType: "POST",
				url: `/api/subscriptions/${subscriptionId}/seats`,
				successCb: () => {
					setSeatName("");
					setSeatFor(null);
					load();
				},
				failureCb: (err?: string) =>
					toast.error(err || m.CANNOT_CONNECT_TO_SERVER, { id: "subscriptions" }),
			});
		},
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[load]
	);

	const release = useCallback(
		(seatId: string) => {
			mutate.fireRequest({
				requestType: "DELETE",
				url: `/api/subscriptions/seats/${seatId}`,
				successCb: () => load(),
				failureCb: (err?: string) =>
					toast.error(err || m.CANNOT_CONNECT_TO_SERVER, { id: "subscriptions" }),
			});
		},
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[load]
	);

	const rows = Array.isArray(list.data) ? list.data : [];

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-start justify-between gap-4">
				<p className="max-w-2xl text-sm text-stone-500 dark:text-stone-400">
					Usage on a paid plan costs nothing per token — the spend is the seat.
					Record each plan and who holds a seat, and that usage is reported as
					covered instead of untracked.
				</p>
				<DemoReadOnly>
					<Button
						size="sm"
						onClick={() => {
							setEditing(null);
							setDraft(draftForVendor(BLANK.vendor));
							setAdjusting(false);
							setAdding((open) => !open);
						}}
					>
						<Plus className="mr-1.5 h-3.5 w-3.5" />
						Add subscription
					</Button>
				</DemoReadOnly>
			</div>

			{/* SHIELD: paid plans the collector reports with no seat on file, one click to add. */}
			<SeatSuggestions onAdded={load} />

			{adding ? (
				<div className="grid gap-3 rounded-md border border-stone-200 p-4 dark:border-stone-800 sm:grid-cols-2 lg:grid-cols-3">
					<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
						Vendor
						<select
							className={selectClass}
							value={draft.vendor}
							onChange={(e) => setDraft(draftForVendor(e.target.value))}
						>
							{SUBSCRIPTION_CATALOG.map((vendor) => (
								<option key={vendor.key} value={vendor.key}>
									{vendor.name}
								</option>
							))}
							<option value={OTHER_VENDOR}>Other</option>
						</select>
					</label>
					<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
						Plan
						{catalogVendor(draft.vendor) ? (
							<select
								className={selectClass}
								value={draft.planKey}
								onChange={(e) => setDraft(withPlan(draft, e.target.value))}
							>
								{catalogVendor(draft.vendor)?.plans.map((plan) => (
									<option key={plan.key} value={plan.key}>
										{plan.name}
										{plan.seatCostMonthly == null ? " — priced by the vendor" : ` — $${plan.seatCostMonthly}/seat`}
									</option>
								))}
								<option value={CUSTOM_PLAN}>Another plan…</option>
							</select>
						) : (
							<Input
								value={draft.plan}
								placeholder="What the vendor calls it"
								onChange={(e) => setDraft({ ...draft, plan: e.target.value })}
							/>
						)}
					</label>
					{draft.planKey === CUSTOM_PLAN && catalogVendor(draft.vendor) ? (
						<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
							Plan name
							<Input
								value={draft.plan}
								placeholder="What the vendor calls it"
								onChange={(e) => setDraft({ ...draft, plan: e.target.value })}
							/>
						</label>
					) : null}
					<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
						Name
						<Input
							value={draft.name}
							placeholder={draft.plan ? `${draft.plan} — Engineering` : "Who this is for"}
							onChange={(e) => setDraft({ ...draft, name: e.target.value })}
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
						Cost per seat, per month
						<Input
							value={draft.seatCostMonthly}
							inputMode="decimal"
							placeholder="200"
							onChange={(e) =>
								setDraft({ ...draft, seatCostMonthly: e.target.value })
							}
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
						Seats paid for
						<Input
							value={draft.seatsPurchased}
							inputMode="numeric"
							onChange={(e) =>
								setDraft({ ...draft, seatsPurchased: e.target.value })
							}
						/>
					</label>

					{/* What the plan covers, spelled the way the collector reports it.
					    Filled from the catalog; shown so nobody has to trust it blindly,
					    and editable for a plan the catalog does not know. */}
					<div className="text-xs text-stone-500 dark:text-stone-400 sm:col-span-2 lg:col-span-3">
						{adjusting || draft.planKey === CUSTOM_PLAN ? (
							<div className="grid gap-3 sm:grid-cols-2">
								<label className="flex flex-col gap-1">
									Tools it pays for
									<Input
										value={draft.matchTools}
										placeholder={`blank covers every ${catalogVendor(draft.vendor)?.name ?? "vendor"} tool`}
										onChange={(e) => setDraft({ ...draft, matchTools: e.target.value })}
									/>
								</label>
								<label className="flex flex-col gap-1">
									Plans as the collector reports them
									<Input
										value={draft.matchPlans}
										placeholder="blank matches any plan"
										onChange={(e) => setDraft({ ...draft, matchPlans: e.target.value })}
									/>
								</label>
							</div>
						) : (
							<p>
								Covers{" "}
								<span className="text-stone-700 dark:text-stone-300">
									{draft.matchTools ? draft.matchTools.split(",").join(", ") : `every ${catalogVendor(draft.vendor)?.name ?? ""} tool`}
								</span>
								{draft.matchPlans ? (
									<>
										{" "}when the tool reports plan{" "}
										<span className="text-stone-700 dark:text-stone-300">{draft.matchPlans.split(",").join(" or ")}</span>
									</>
								) : (
									", whichever plan the tool reports"
								)}
								.{" "}
								<button type="button" className="underline underline-offset-2" onClick={() => setAdjusting(true)}>
									Adjust
								</button>
							</p>
						)}
					</div>

					<div className="flex items-end gap-2">
						<Button size="sm" onClick={save} disabled={mutate.isLoading}>
							{editing ? "Save changes" : "Add"}
						</Button>
						<Button
							size="sm"
							variant="outline"
							onClick={() => {
								setAdding(false);
								setEditing(null);
								setAdjusting(false);
								setDraft(draftForVendor(BLANK.vendor));
							}}
						>
							Cancel
						</Button>
					</div>
				</div>
			) : null}

			{rows.length === 0 ? (
				<p className="rounded-md border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
					No subscriptions recorded yet, so every paid-plan response is reported
					as untracked.
				</p>
			) : (
				rows.map((subscription) => (
					<div
						key={subscription.id}
						className="rounded-md border border-stone-200 p-4 dark:border-stone-800"
					>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div>
								<div className="flex items-center gap-2">
									<span className="font-medium text-stone-900 dark:text-stone-100">
										{subscription.name}
									</span>
									<Badge variant="outline">{catalogVendor(subscription.vendor)?.name ?? subscription.vendor}</Badge>
									{subscription.managedBy ? (
										<Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" title={m.SUBSCRIPTION_SYNCED_FROM_VENDOR_HELP}>
											{m.SUBSCRIPTION_SYNCED_FROM_VENDOR}
										</Badge>
									) : null}
									{subscription.plan ? (
										<span className="text-xs text-stone-500 dark:text-stone-400">
											{subscription.plan}
										</span>
									) : null}
								</div>
								<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
									{money(subscription.seatCostMonthly, subscription.currency)} per
									seat · {subscription.seats.length} assigned of{" "}
									{subscription.seatsPurchased} paid ·{" "}
									{money(subscription.monthlyCost, subscription.currency)} a month
								</p>
							</div>
							<div className="flex items-center gap-1">
								<DemoReadOnly>
									<Button
										size="sm"
										variant="ghost"
										onClick={() => edit(subscription)}
										title="Edit"
									>
										<Pencil className="h-3.5 w-3.5 text-stone-400" />
									</Button>
								</DemoReadOnly>
								<DemoReadOnly>
									<Button
										size="sm"
										variant="ghost"
										onClick={() => remove(subscription.id)}
										title="Remove"
									>
										<Trash2 className="h-3.5 w-3.5 text-stone-400" />
									</Button>
								</DemoReadOnly>
							</div>
						</div>

						<div className="mt-3 flex flex-wrap items-center gap-2">
							{subscription.seats.map((seat) => (
								<span
									key={seat.id}
									className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 px-2.5 py-1 text-xs dark:border-stone-700"
								>
									{/* SHIELD: workspace isolation — the person's page is Security's; in Finance the name opens their spend (/costs?user=). */}
									<EntityLink kind="person" name={seat.userName} label={seat.displayName || seat.userName} />
									<DemoReadOnly>
										<button
											type="button"
											onClick={() => release(seat.id)}
											title="Release this seat"
											className="text-stone-400 hover:text-red-500"
										>
											<UserMinus className="h-3 w-3" />
										</button>
									</DemoReadOnly>
								</span>
							))}

							{seatFor === subscription.id ? (
								<span className="inline-flex items-center gap-1.5">
									<Input
										autoFocus
										value={seatName}
										list="observed-people"
										placeholder="user name the collector reports"
										className="h-8 w-64"
										onChange={(e) => setSeatName(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === "Enter") assign(subscription.id, seatName);
											if (e.key === "Escape") setSeatFor(null);
										}}
									/>
									<DemoReadOnly>
										<Button size="sm" onClick={() => assign(subscription.id, seatName)}>
											Assign
										</Button>
									</DemoReadOnly>
								</span>
							) : (
								<DemoReadOnly>
									<Button
										size="sm"
										variant="outline"
										onClick={() => {
											setSeatFor(subscription.id);
											setSeatName("");
										}}
									>
										<UserPlus className="mr-1.5 h-3.5 w-3.5" />
										Assign a seat
									</Button>
								</DemoReadOnly>
							)}
						</div>

						<SubscriptionCharges
							subscriptionId={subscription.id}
							currency={subscription.currency}
							charges={subscription.charges ?? []}
							onChange={load}
							seatHolders={subscription.seats.map((seat) => seat.userName)}
						/>
					</div>
				))
			)}

			{/* SHIELD: Claude plan limits and extra usage, as Claude Code reported them. */}
			<PlanLimits />

			{/* The people the collector has actually seen, so a seat is chosen
			    rather than typed from memory. */}
			<datalist id="observed-people">
				{observedPeople.map((person) => (
					<option key={person} value={person} />
				))}
			</datalist>
		</div>
	);
}
