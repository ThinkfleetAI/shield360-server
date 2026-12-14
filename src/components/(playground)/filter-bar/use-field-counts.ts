"use client";

// SHIELD: shared filter bar — field and value counts, asked for only while a
// picker is open (never on page load), one request at a time, cancelled when
// the picker closes or moves on.

import { useEffect, useState } from "react";
import getMessage from "@/constants/messages";
import type { FilterScope, FilterSignal } from "@/lib/platform/filter-query/model";

export const FILTER_FIELDS_URL = "/api/telemetry/filter-fields";

export type KeyCount = { scope: FilterScope; key: string; count: number | null };
export type ValueCount = { value: string; count: number };
export type CountState<T> = {
	status: "idle" | "loading" | "ready" | "error" | "unsupported";
	items: T[];
	clamped: boolean;
	error: string | null;
};

function idle<T>(): CountState<T> {
	return { status: "idle", items: [], clamped: false, error: null };
}

function useCounts<T>(body: Record<string, unknown> | null, pick: (json: any) => T[]): CountState<T> {
	const [state, setState] = useState<CountState<T>>(idle);
	const key = body ? JSON.stringify(body) : null;
	useEffect(() => {
		if (!key) {
			setState(idle<T>());
			return;
		}
		const controller = new AbortController();
		setState({ status: "loading", items: [], clamped: false, error: null });
		fetch(FILTER_FIELDS_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: key, signal: controller.signal })
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().FILTER_BAR_COUNTS_FAILED);
				const items = pick(json);
				setState({ status: json.unsupported ? "unsupported" : "ready", items, clamped: !!json.window?.clamped, error: null });
			})
			.catch((err: unknown) => {
				if (controller.signal.aborted) return;
				setState({ status: "error", items: [], clamped: false, error: err instanceof Error ? err.message : String(err) });
			});
		return () => controller.abort();
		// `key` stands for the body; `pick` is a fixed reader.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [key]);
	return state;
}

/** The fields to pick from, while `enabled`. */
export function useFieldKeys(signal: FilterSignal, base: (() => Record<string, unknown>) | null, enabled: boolean): CountState<KeyCount> {
	const body = enabled && base ? { ...base(), signal, mode: "keys" } : null;
	return useCounts<KeyCount>(body, (json) => (Array.isArray(json.keys) ? json.keys : []));
}

/** A field's values, while one is chosen. */
export function useFieldValues(
	signal: FilterSignal,
	base: (() => Record<string, unknown>) | null,
	field: { scope: FilterScope; key: string } | null
): CountState<ValueCount> {
	const body = field && base ? { ...base(), signal, mode: "values", scope: field.scope, key: field.key } : null;
	return useCounts<ValueCount>(body, (json) => (Array.isArray(json.values) ? json.values : []));
}
