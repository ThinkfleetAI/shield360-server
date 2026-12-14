"use client";

// SHIELD: migration — "Your bill": their Datadog bill (entered, or estimated
// from list prices) against Shield360 Cloud's published plans
// (lib/migration/bill.ts). Every figure is labeled an estimate.

import { useMemo, useState } from "react";
import { Receipt } from "lucide-react";
import { Input } from "@/components/base/input/input";
import getMessage from "@/constants/messages";
import { estimateBill, type BillInput, type BillLine } from "@/lib/migration/bill";
import type { Detected } from "@/lib/migration/types";

const FIELDS = ["monthlyBill", "hosts", "apmHosts", "customMetrics", "logGb", "spansMillions", "apps"] as const;
type Field = (typeof FIELDS)[number];

const usd = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function Lines({ lines, labels }: { lines: BillLine[]; labels: Record<BillLine["key"], (q: number) => string> }) {
	return (
		<ul className="flex flex-col gap-1 text-xs text-text-secondary">
			{lines
				.filter((l) => l.monthly > 0 || l.key === "base")
				.map((l) => (
					<li key={l.key} className="flex justify-between gap-4">
						<span>{labels[l.key](l.quantity)}</span>
						<span className="tabular-nums">{usd(l.monthly)}</span>
					</li>
				))}
		</ul>
	);
}

export default function BillEstimate({ detected }: { detected: Detected | null }) {
	const m = getMessage();
	const [values, setValues] = useState<Record<Field, string>>({ monthlyBill: "", hosts: "", apmHosts: "", customMetrics: detected?.customMetrics.length ? String(detected.customMetrics.length) : "", logGb: "", spansMillions: "", apps: "" });
	const input: BillInput = useMemo(() => Object.fromEntries(FIELDS.map((f) => [f, values[f].trim() ? Number(values[f]) : null])) as BillInput, [values]);
	const estimate = useMemo(() => estimateBill(input), [input]);
	const any = FIELDS.some((f) => values[f].trim());

	return (
		<section className="flex flex-col gap-4 rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
			<div className="flex items-start gap-2">
				<Receipt aria-hidden="true" className="mt-0.5 size-4 text-fg-quaternary" />
				<div>
					<h2 className="text-sm font-semibold text-text-primary">{m.MIGUI_BILL_TITLE}</h2>
					<p className="text-xs text-tertiary">{m.MIGUI_BILL_HINT}</p>
				</div>
			</div>
			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				{FIELDS.map((f) => (
					<Input key={f} size="sm" type="number" inputMode="decimal" label={m.MIGUI_BILL_FIELDS[f]} value={values[f]} onChange={(v) => setValues((s) => ({ ...s, [f]: v }))} />
				))}
			</div>
			{any ? (
				<div className="grid gap-4 md:grid-cols-3">
					<div className="flex flex-col gap-2 rounded-lg bg-bg-secondary p-3 ring-1 ring-border-secondary">
						<p className="text-xs font-medium text-text-secondary">{estimate.datadog.source === "entered" ? m.MIGUI_BILL_DATADOG_ENTERED : m.MIGUI_BILL_DATADOG_ESTIMATED}</p>
						<p className="text-xl font-semibold text-text-primary tabular-nums">{m.MIGUI_PER_MONTH(usd(estimate.datadog.monthly))}</p>
						{estimate.datadog.source === "estimated" ? <Lines lines={estimate.datadog.lines} labels={m.MIGUI_BILL_LINES} /> : null}
					</div>
					<div className="flex flex-col gap-2 rounded-lg bg-bg-secondary p-3 ring-1 ring-border-secondary">
						<p className="text-xs font-medium text-text-secondary">{m.MIGUI_BILL_SHIELD360(estimate.shield360.tierName)}</p>
						<p className="text-xl font-semibold text-text-primary tabular-nums">{m.MIGUI_PER_MONTH(usd(estimate.shield360.monthly))}</p>
						<Lines lines={estimate.shield360.lines} labels={m.MIGUI_BILL_LINES} />
						{estimate.shield360.retentionDays ? <p className="text-xs text-tertiary">{m.MIGUI_BILL_RETENTION(estimate.shield360.retentionDays)}</p> : null}
					</div>
					<div className="flex flex-col gap-2 rounded-lg bg-bg-secondary p-3 ring-1 ring-border-secondary">
						<p className="text-xs font-medium text-text-secondary">{m.MIGUI_BILL_DIFFERENCE}</p>
						<p className={`text-xl font-semibold tabular-nums ${estimate.savings >= 0 ? "text-success-primary" : "text-error-primary"}`}>
							{estimate.savings >= 0 ? m.MIGUI_BILL_SAVES(usd(estimate.savings), estimate.savingsPercent) : m.MIGUI_BILL_COSTS_MORE(usd(-estimate.savings))}
						</p>
					</div>
				</div>
			) : null}
			<ul className="flex flex-col gap-1 text-xs text-tertiary">
				<li>{m.MIGUI_BILL_LABEL_ESTIMATE(estimate.pricesAsOf)}</li>
				{estimate.observabilityPricePlaceholder ? <li>{m.MIGUI_BILL_LABEL_PLACEHOLDER}</li> : null}
			</ul>
		</section>
	);
}
