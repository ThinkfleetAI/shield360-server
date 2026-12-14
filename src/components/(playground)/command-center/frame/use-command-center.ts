"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getRequestHeaders } from "@/utils/api";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";

/**
 * SHIELD: business command centers — one aggregated read per command center,
 * refreshed every five minutes while the page is open (never faster than a
 * minute: these are business views, and the server caches them), at once on
 * Refresh, after an action, and when the project or environment changes.
 */
export const COMMAND_CENTER_REFRESH_MS = 5 * 60_000;

export type CallResult<T = unknown> = { ok: boolean; status: number; data: T | null; err: string | null };

/** A JSON request with the app's context headers; never throws. */
export async function callJson<T = unknown>(url: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET", body?: unknown): Promise<CallResult<T>> {
	try {
		const res = await fetch(url, {
			method,
			credentials: "same-origin",
			headers: getRequestHeaders(body === undefined ? undefined : { "Content-Type": "application/json" }),
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const json = (await res.json().catch(() => null)) as { data?: T; err?: string; error?: string } | null;
		return { ok: res.ok, status: res.status, data: (json?.data ?? null) as T | null, err: res.ok ? null : json?.err || json?.error || null };
	} catch {
		return { ok: false, status: 0, data: null, err: null };
	}
}

export function useCommandCenter<T>(url: string) {
	const project = useRootStore(getCurrentProject);
	const environment = useRootStore(getCurrentProjectEnvironment);
	const pingStatus = useRootStore(getPingStatus);
	const [data, setData] = useState<T | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
	const seq = useRef(0);
	const projectId = `${(project as { id?: string } | null | undefined)?.id ?? ""}:${String(environment ?? "")}`;

	const refresh = useCallback(async () => {
		const id = ++seq.current;
		setLoading(true);
		const result = await callJson<T>(url);
		if (id !== seq.current) return;
		setLoading(false);
		if (result.ok && result.data) {
			setData(result.data);
			setError(null);
			setUpdatedAt(new Date());
		} else {
			setError(result.err || "failed");
		}
	}, [url]);

	// A new project or environment: what was shown belongs to the old one.
	useEffect(() => {
		setData(null);
		setError(null);
	}, [projectId]);

	useEffect(() => {
		if (pingStatus === "pending") return;
		void refresh();
		const timer = setInterval(() => {
			if (typeof document === "undefined" || document.visibilityState !== "hidden") void refresh();
		}, COMMAND_CENTER_REFRESH_MS);
		return () => clearInterval(timer);
	}, [refresh, pingStatus, projectId]);

	return { data, error, loading, updatedAt, refresh };
}
