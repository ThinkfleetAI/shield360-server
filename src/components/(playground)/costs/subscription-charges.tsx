"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";

// SHIELD: one-off charges on a subscription — extra usage bought after a
// plan's weekly or monthly limit ran out, or a top-up. Vendors do not report
// these anywhere Shield360 can read, so they are entered from the receipt and
// count as actual spend on the day they were charged.

export type SubscriptionChargeRow = {
	id: string;
	amount: number;
	chargedAt: string;
	kind: string;
	note: string;
	/** SHIELD: the seat holder it was for; "" when not stated. */
	userName?: string;
};

const selectClass =
	"h-9 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";

const today = () => new Date().toISOString().slice(0, 10);

function money(value: number, currency: string) {
	return `${currency === "USD" ? "$" : ""}${value.toLocaleString(undefined, {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	})}${currency === "USD" ? "" : ` ${currency}`}`;
}

export default function SubscriptionCharges({
	subscriptionId,
	currency,
	charges,
	onChange,
	seatHolders = [],
}: {
	subscriptionId: string;
	currency: string;
	charges: SubscriptionChargeRow[];
	onChange: () => void;
	/** SHIELD: who holds a seat, so a charge can be put on the person who incurred it. */
	seatHolders?: string[];
}) {
	const m = getMessage();
	const mutate = useFetchWrapper();
	const [open, setOpen] = useState(false);
	const [amount, setAmount] = useState("");
	const [chargedAt, setChargedAt] = useState(today);
	const [kind, setKind] = useState("extra_usage");
	const [note, setNote] = useState("");
	// With one seat holder the charge is theirs anyway; the choice matters with several.
	const [userName, setUserName] = useState("");

	const reset = () => {
		setOpen(false);
		setAmount("");
		setChargedAt(today());
		setKind("extra_usage");
		setNote("");
		setUserName("");
	};

	const save = () => {
		mutate.fireRequest({
			body: JSON.stringify({ amount: Number(amount), chargedAt, kind, note, ...(userName ? { userName } : {}) }),
			requestType: "POST",
			url: `/api/subscriptions/${subscriptionId}/charges`,
			successCb: () => {
				toast.success(m.SUBSCRIPTION_CHARGES_SAVED, { id: "subscriptions" });
				reset();
				onChange();
			},
			failureCb: (err?: string) =>
				toast.error(err || m.CANNOT_CONNECT_TO_SERVER, { id: "subscriptions" }),
		});
	};

	const remove = (chargeId: string) => {
		mutate.fireRequest({
			requestType: "DELETE",
			url: `/api/subscriptions/charges/${chargeId}`,
			successCb: () => {
				toast.success(m.SUBSCRIPTION_CHARGES_REMOVED, { id: "subscriptions" });
				onChange();
			},
			failureCb: (err?: string) =>
				toast.error(err || m.CANNOT_CONNECT_TO_SERVER, { id: "subscriptions" }),
		});
	};

	const total = charges.reduce((sum, charge) => sum + charge.amount, 0);
	const kindLabel = (value: string) =>
		value === "other" ? m.SUBSCRIPTION_CHARGES_KIND_OTHER : m.SUBSCRIPTION_CHARGES_KIND_EXTRA_USAGE;

	return (
		<div className="mt-3 border-t border-stone-100 pt-3 dark:border-stone-800">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<p className="text-xs font-medium text-stone-700 dark:text-stone-300">
						{m.SUBSCRIPTION_CHARGES_TITLE}
					</p>
					<p className="text-xs text-stone-500 dark:text-stone-400">
						{charges.length
							? m.SUBSCRIPTION_CHARGES_TOTAL(money(total, currency), charges.length)
							: m.SUBSCRIPTION_CHARGES_HELP}
					</p>
				</div>
				{!open ? (
					<DemoReadOnly>
						<Button size="sm" variant="outline" onClick={() => setOpen(true)}>
							<Plus className="mr-1.5 h-3.5 w-3.5" />
							{m.SUBSCRIPTION_CHARGES_ADD}
						</Button>
					</DemoReadOnly>
				) : null}
			</div>

			{open ? (
				<div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
						{m.SUBSCRIPTION_CHARGES_AMOUNT} ({currency})
						<Input
							autoFocus
							value={amount}
							inputMode="decimal"
							placeholder="50"
							onChange={(e) => setAmount(e.target.value)}
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
						{m.SUBSCRIPTION_CHARGES_DATE}
						<Input
							type="date"
							value={chargedAt}
							max={today()}
							onChange={(e) => setChargedAt(e.target.value)}
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
						{m.SUBSCRIPTION_CHARGES_KIND}
						<select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value)}>
							<option value="extra_usage">{m.SUBSCRIPTION_CHARGES_KIND_EXTRA_USAGE}</option>
							<option value="other">{m.SUBSCRIPTION_CHARGES_KIND_OTHER}</option>
						</select>
					</label>
					{seatHolders.length > 1 ? (
						<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
							{m.SUBSCRIPTION_CHARGES_PERSON}
							<select className={selectClass} value={userName} onChange={(e) => setUserName(e.target.value)}>
								<option value="">{m.SUBSCRIPTION_CHARGES_PERSON_NONE}</option>
								{seatHolders.map((holder) => (
									<option key={holder} value={holder}>
										{holder}
									</option>
								))}
							</select>
						</label>
					) : null}
					<label className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
						{m.SUBSCRIPTION_CHARGES_NOTE}
						<Input
							value={note}
							placeholder={m.SUBSCRIPTION_CHARGES_NOTE_PLACEHOLDER}
							onChange={(e) => setNote(e.target.value)}
						/>
					</label>
					<div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4">
						<Button size="sm" onClick={save} disabled={mutate.isLoading || !(Number(amount) > 0)}>
							{m.SUBSCRIPTION_CHARGES_SAVE}
						</Button>
						<Button size="sm" variant="outline" onClick={reset}>
							{m.SUBSCRIPTION_CHARGES_CANCEL}
						</Button>
					</div>
				</div>
			) : null}

			{charges.length ? (
				<ul className="mt-2 divide-y divide-stone-100 text-xs dark:divide-stone-800">
					{charges.map((charge) => (
						<li key={charge.id} className="flex items-center justify-between gap-2 py-1.5">
							<span className="text-stone-600 dark:text-stone-300">
								{new Date(charge.chargedAt).toLocaleDateString(undefined, { timeZone: "UTC" })} ·{" "}
								{kindLabel(charge.kind)}
								{charge.userName ? <span> · {charge.userName}</span> : null}
								{charge.note ? <span className="text-stone-400"> · {charge.note}</span> : null}
							</span>
							<span className="flex items-center gap-2">
								<span className="tabular-nums text-stone-900 dark:text-stone-100">
									{money(charge.amount, currency)}
								</span>
								<button
									type="button"
									onClick={() => remove(charge.id)}
									title={m.SUBSCRIPTION_CHARGES_REMOVE}
									aria-label={m.SUBSCRIPTION_CHARGES_REMOVE}
									className="text-stone-400 hover:text-red-500"
								>
									<Trash2 className="h-3 w-3" />
								</button>
							</span>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}
