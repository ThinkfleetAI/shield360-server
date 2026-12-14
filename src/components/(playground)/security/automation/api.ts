"use client";

import { useCallback, useEffect, useState } from "react";
import getMessage from "@/constants/messages";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: security automation screens — one JSON read that follows the
// current project and environment (switching either reads again and drops
// what is on screen), and one way to send a change. The routes authorize and
// validate; these only carry their answers, errors included.

export type Load<T> = { data: T | null; loading: boolean; error: string | null; denied: boolean; reload: () => void };

/** The current project and environment, as a key: a new one drops what is on screen. */
export function useScopeKey(): { key: string; ready: boolean } {
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const configs = useRootStore(getDatabaseConfigList) as { id: string; isCurrent?: boolean }[] | undefined;
	const configId = Array.isArray(configs) ? (configs.find((c) => c.isCurrent)?.id ?? "") : "";
	return { key: `${project?.id ?? ""}|${configId}`, ready: !!project?.id };
}

export function useJson<T>(url: string | null): Load<T> {
	const { key, ready } = useScopeKey();
	const [data, setData] = useState<T | null>(null);
	const [loading, setLoading] = useState(!!url);
	const [error, setError] = useState<string | null>(null);
	const [denied, setDenied] = useState(false);
	const [tick, setTick] = useState(0);
	const reload = useCallback(() => setTick((t) => t + 1), []);

	useEffect(() => setData(null), [key]);
	useEffect(() => {
		if (!url || !ready) return;
		let live = true;
		setLoading(true);
		fetch(url, { method: "GET", headers: getRequestHeaders(), cache: "no-store" })
			.then(async (res) => {
				const body = await res.json().catch(() => null);
				if (!live) return;
				if (res.status === 401 || res.status === 403 || res.status === 402) {
					setDenied(true);
					setError((body && typeof body.err === "string" && body.err) || getMessage().PB_DENIED);
					return;
				}
				if (!res.ok) {
					setError((body && typeof body.err === "string" && body.err) || getMessage().PB_LOAD_FAILED);
					return;
				}
				setDenied(false);
				setError(null);
				setData(body as T);
			})
			.catch(() => live && setError(getMessage().PB_LOAD_FAILED))
			.finally(() => live && setLoading(false));
		return () => {
			live = false;
		};
	}, [url, ready, key, tick]);

	return { data, loading, error, denied, reload };
}

export type Sent<T> = { ok: true; body: T } | { ok: false; err: string; status: number; body: Record<string, unknown> | null };

export async function sendJson<T = unknown>(method: "POST" | "PUT" | "DELETE", url: string, body?: unknown): Promise<Sent<T>> {
	try {
		const res = await fetch(url, {
			method,
			headers: getRequestHeaders({ "Content-Type": "application/json" }),
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
		if (!res.ok) return { ok: false, status: res.status, err: (json && typeof json.err === "string" && json.err) || getMessage().PB_SAVE_FAILED, body: json };
		return { ok: true, body: json as T };
	} catch {
		return { ok: false, status: 0, err: getMessage().PB_SAVE_FAILED, body: null };
	}
}
