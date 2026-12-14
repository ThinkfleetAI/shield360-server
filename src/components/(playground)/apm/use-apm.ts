"use client";

import { useCallback, useEffect, useState } from "react";
import getMessage from "@/constants/messages";

/** SHIELD: APM — GETs an APM route; aborts the previous call when the URL changes. */
export function useApm<T>(url: string | null): { data: T | null; error: string | null; loading: boolean; retry: () => void } {
	const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: !!url });
	const [nonce, setNonce] = useState(0);
	useEffect(() => {
		if (!url) return;
		const controller = new AbortController();
		setState((s) => ({ ...s, loading: true, error: null }));
		fetch(url, { signal: controller.signal })
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().APM_LOAD_FAILED);
				setState({ data: json.data as T, error: null, loading: false });
			})
			.catch((err: unknown) => {
				if (controller.signal.aborted) return;
				setState({ data: null, error: err instanceof Error ? err.message : String(err), loading: false });
			});
		return () => controller.abort();
	}, [url, nonce]);
	return { ...state, retry: useCallback(() => setNonce((n) => n + 1), []) };
}
