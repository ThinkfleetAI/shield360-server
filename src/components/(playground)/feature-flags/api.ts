"use client";

/**
 * SHIELD: feature flags — what the flag screens share: the API helpers (a
 * change answered 202 waits for approval and saved nothing yet) and a loader
 * that reads again when the project or environment changes.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useScopeKey } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

export const FLAGS_URL = "/api/flags";
export const SEGMENTS_URL = "/api/flags/segments";
export const SCHEDULES_URL = "/api/flags/schedules";
export const AUTOMATIONS_URL = "/api/flags/automations";
export const EXPERIMENTS_URL = "/api/flags/experiments";
export const flagUrl = (id: string, action?: "toggle" | "archive" | "revert") =>
	`${FLAGS_URL}/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;

export class FlagApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly detail?: { code?: string; path?: string }
	) {
		super(message);
	}
}

type Body<T> = { data?: T; err?: string; detail?: { code?: string; path?: string }; submittedForApproval?: boolean };

async function request<T>(url: string, init?: RequestInit): Promise<{ status: number; body: Body<T> }> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as Body<T>;
	if (!response.ok) throw new FlagApiError(body.err || getMessage().FLAGS_LOAD_FAILED, response.status, body.detail);
	return { status: response.status, body };
}

export async function flagsApi<T>(url: string): Promise<T> {
	return (await request<T>(url)).body.data as T;
}

/** A change to a flag. `submitted` when it now waits for approval: nothing was saved yet. */
export async function flagChange<T>(url: string, method: "POST" | "PATCH" | "DELETE", payload: unknown): Promise<{ data: T | null; submitted: boolean }> {
	const { status, body } = await request<T>(url, { method, body: JSON.stringify(payload) });
	const submitted = status === 202 || body.submittedForApproval === true;
	return { data: submitted ? null : ((body.data ?? null) as T | null), submitted };
}

export type Load<T> = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: T };

/** Loads `url` for the current project and environment; an answer for an older scope is dropped. */
export function useFlagData<T>(url: string | null): [Load<T>, () => void] {
	const scopeKey = useScopeKey();
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const latest = useRef(0);
	const fetchNow = useCallback(() => {
		if (!url || scopeKey === null) return;
		const id = ++latest.current;
		flagsApi<T>(url)
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				const message = err instanceof Error ? err.message : getMessage().FLAGS_LOAD_FAILED;
				setLoad(err instanceof FlagApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [url, scopeKey]);
	useEffect(() => {
		setLoad({ state: "loading" });
		fetchNow();
	}, [fetchNow]);
	return [load, fetchNow];
}

export function when(value: string | null | undefined): string {
	if (!value) return "";
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

/** A short random id for a new rule. */
export function newRuleId(): string {
	const bytes = new Uint8Array(6);
	if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
	else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
	return "r" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
