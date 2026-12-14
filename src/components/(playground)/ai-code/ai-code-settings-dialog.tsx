"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

// The three numbers every money figure on the page is built from. Kept in
// a dialog rather than a settings page because the reader of the report is
// the one who needs to see, and question, the assumptions behind it.

export type AiCodeSettingsValue = {
	hourlyRate: number;
	minutesPerLine: number;
	windowDays: number;
	prChecks: boolean;
	/** SHIELD: net value of AI code — null until set. */
	minutesPerWrittenLine?: number | null;
};

type Props = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	value: AiCodeSettingsValue | null;
	onSaved: (value: AiCodeSettingsValue) => void;
};

function Field({
	id,
	label,
	help,
	value,
	onChange,
	step,
	min,
	max,
}: {
	id: string;
	label: string;
	help: string;
	value: string;
	onChange: (value: string) => void;
	step: string;
	min: number;
	max: number;
}) {
	return (
		<div className="grid gap-1.5">
			<Label htmlFor={id}>{label}</Label>
			<Input
				id={id}
				type="number"
				inputMode="decimal"
				step={step}
				min={min}
				max={max}
				value={value}
				onChange={(event) => onChange(event.target.value)}
			/>
			<p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>
		</div>
	);
}

export default function AiCodeSettingsDialog({ open, onOpenChange, value, onSaved }: Props) {
	const m = getMessage();
	const save = useFetchWrapper<AiCodeSettingsValue>();
	const [hourlyRate, setHourlyRate] = useState("0");
	const [minutesPerLine, setMinutesPerLine] = useState("3");
	const [windowDays, setWindowDays] = useState("30");
	const [prChecks, setPrChecks] = useState(false);
	const [minutesPerWrittenLine, setMinutesPerWrittenLine] = useState("");

	useEffect(() => {
		if (!open || !value) return;
		setHourlyRate(String(value.hourlyRate));
		setMinutesPerLine(String(value.minutesPerLine));
		setWindowDays(String(value.windowDays));
		setPrChecks(Boolean(value.prChecks));
		setMinutesPerWrittenLine(value.minutesPerWrittenLine === null || value.minutesPerWrittenLine === undefined ? "" : String(value.minutesPerWrittenLine));
	}, [open, value]);

	const submit = () => {
		save.fireRequest({
			url: "/api/ai-code/settings",
			requestType: "PUT",
			body: JSON.stringify({
				hourlyRate: Number(hourlyRate),
				minutesPerLine: Number(minutesPerLine),
				windowDays: Number(windowDays),
				prChecks,
				// Blank stays unset: the net value panel asks for it rather than assuming one.
				minutesPerWrittenLine: minutesPerWrittenLine.trim() === "" ? null : Number(minutesPerWrittenLine),
			}),
			responseDataKey: "data",
			successCb: (saved: AiCodeSettingsValue) => {
				toast.success(m.AI_CODE_SETTINGS_SAVED, { id: "ai-code-settings" });
				onSaved(saved);
				onOpenChange(false);
			},
			failureCb: (err?: string) =>
				toast.error(err || m.AI_CODE_SETTINGS_FAILED, { id: "ai-code-settings" }),
		});
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{m.AI_CODE_SETTINGS}</DialogTitle>
					<DialogDescription>{m.AI_CODE_SETTINGS_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="grid gap-4 py-2">
					<Field
						id="ai-code-hourly-rate"
						label={m.AI_CODE_HOURLY_RATE}
						help={m.AI_CODE_HOURLY_RATE_HELP}
						value={hourlyRate}
						onChange={setHourlyRate}
						step="1"
						min={0}
						max={10000}
					/>
					<Field
						id="ai-code-minutes-per-line"
						label={m.AI_CODE_MINUTES_PER_LINE}
						help={m.AI_CODE_MINUTES_PER_LINE_HELP}
						value={minutesPerLine}
						onChange={setMinutesPerLine}
						step="0.5"
						min={0}
						max={600}
					/>
					<Field
						id="ai-code-minutes-per-written-line"
						label={m.AI_CODE_MINUTES_PER_WRITTEN_LINE}
						help={m.AI_CODE_MINUTES_PER_WRITTEN_LINE_HELP}
						value={minutesPerWrittenLine}
						onChange={setMinutesPerWrittenLine}
						step="0.5"
						min={0}
						max={600}
					/>
					<Field
						id="ai-code-window-days"
						label={m.AI_CODE_WINDOW_DAYS}
						help={m.AI_CODE_WINDOW_DAYS_HELP}
						value={windowDays}
						onChange={setWindowDays}
						step="1"
						min={1}
						max={365}
					/>
					<div className="flex items-start justify-between gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-800">
						<div className="grid gap-1">
							<Label htmlFor="ai-code-pr-checks">{m.AI_CODE_PR_CHECKS}</Label>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_CODE_PR_CHECKS_HELP}</p>
						</div>
						<Switch id="ai-code-pr-checks" checked={prChecks} onCheckedChange={setPrChecks} />
					</div>
				</div>
				<DialogFooter>
					<Button size="sm" onClick={submit} disabled={save.isLoading}>
						{m.AI_CODE_SETTINGS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
