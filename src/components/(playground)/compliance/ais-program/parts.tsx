"use client";

/**
 * SHIELD: NAIC AIS Program — what the page's tabs share: one way to call the
 * routes (the answer's data, or its error sentence), compact labelled
 * fields, and the selects. The server checks every permission; these only
 * draw.
 */

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getRequestHeaders } from "@/utils/api";
import getMessage from "@/constants/messages";

export const BASE = "/api/governance/ais-program";
export const NONE = "__none__";
export const LINK = "text-sky-700 hover:underline dark:text-sky-400";
export const MUTED = "text-xs text-stone-500 dark:text-stone-400";
export const TABLE = "w-full text-left text-sm";
export const TH = "border-b border-stone-200 px-2 py-1.5 text-xs font-medium text-stone-500 dark:border-stone-800 dark:text-stone-400";
export const TD = "border-b border-stone-100 px-2 py-1.5 align-top text-stone-800 dark:border-stone-800 dark:text-stone-200";

export type CallResult<T> = { ok: true; data: T } | { ok: false; err: string };

/** Calls a route; the answer's `data`, or the sentence to show. */
export async function call<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<CallResult<T>> {
	try {
		const response = await fetch(url, {
			method,
			headers: getRequestHeaders(body === undefined ? {} : { "Content-Type": "application/json" }),
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const json = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
		if (!response.ok) return { ok: false, err: json.err || getMessage().AIS_SAVE_FAILED };
		return { ok: true, data: json.data as T };
	} catch {
		return { ok: false, err: getMessage().AIS_SAVE_FAILED };
	}
}

export function Field({ id, label, hint, children, wide }: { id: string; label: string; hint?: string; children: React.ReactNode; wide?: boolean }) {
	return (
		<div className={`flex flex-col gap-1 ${wide ? "md:col-span-2" : ""}`}>
			<label htmlFor={id} className="text-xs font-medium text-stone-700 dark:text-stone-300">
				{label}
			</label>
			{children}
			{hint ? <span className={MUTED}>{hint}</span> : null}
		</div>
	);
}

export function Pick({
	id,
	value,
	options,
	onChange,
	label,
	disabled,
	allowNone,
	className = "h-8 text-xs",
}: {
	id: string;
	value: string | null;
	options: { value: string; label: string }[];
	onChange: (value: string | null) => void;
	label: string;
	disabled?: boolean;
	allowNone?: boolean;
	className?: string;
}) {
	const m = getMessage();
	return (
		<Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? null : v)} disabled={disabled}>
			<SelectTrigger id={id} className={className} aria-label={label}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{allowNone ? <SelectItem value={NONE}>{m.AIS_NONE_OPTION}</SelectItem> : null}
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

export const labelled = (labels: Record<string, string>, keys: readonly string[]) => keys.map((k) => ({ value: k, label: labels[k] ?? k }));

export function FormError({ message }: { message: string }) {
	if (!message) return null;
	return (
		<p role="alert" className="text-xs text-red-700 dark:text-red-400">
			{message}
		</p>
	);
}

export function Empty() {
	return <p className={MUTED}>{getMessage().AIS_NONE}</p>;
}

/** "a | b | c" lines into rows of cells. */
export const splitLines = (text: string) =>
	text
		.split("\n")
		.map((line) => line.split("|").map((c) => c.trim()))
		.filter((cells) => cells.some(Boolean));
