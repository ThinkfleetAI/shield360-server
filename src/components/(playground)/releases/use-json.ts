"use client";

import { useEffect, useState } from "react";
import getMessage from "@/constants/messages";

// SHIELD: release tracking and feedback — a GET that reloads when its URL
// changes. A null URL is nothing to load. Errors are the route's own message.

export type Load<T> = { loading: boolean; error: string | null; data: T | null };
const idle = <T,>(): Load<T> => ({ loading: false, error: null, data: null });

export async function getJson<T>(url: string): Promise<T> {
	const res = await fetch(url, { cache: "no-store" });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(typeof body?.err === "string" ? body.err : getMessage().RELEASES_UNAVAILABLE);
	return body as T;
}

export function useJson<T>(url: string | null): Load<T> {
	const [state, setState] = useState<Load<T>>(idle<T>());
	useEffect(() => {
		if (!url) {
			setState(idle<T>());
			return;
		}
		let live = true;
		setState((s) => ({ ...s, loading: true, error: null }));
		getJson<T>(url)
			.then((data) => live && setState({ loading: false, error: null, data }))
			.catch((err) => live && setState({ loading: false, error: err instanceof Error ? err.message : String(err), data: null }));
		return () => {
			live = false;
		};
	}, [url]);
	return state;
}

