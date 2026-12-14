"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import getMessage from "@/constants/messages";

// SHIELD: customer portal — the portal pages' fetch helper. Same-origin
// requests with the portal cookie only: no SaaS headers, no tenant headers.

export class PortalApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

export async function portalApi<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
	const { json, ...rest } = init || {};
	const response = await fetch(url, {
		...rest,
		cache: "no-store",
		credentials: "same-origin",
		headers: json !== undefined ? { "Content-Type": "application/json" } : undefined,
		body: json !== undefined ? JSON.stringify(json) : rest.body,
	});
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
	if (response.status === 401 && typeof window !== "undefined" && !url.startsWith("/api/portal/auth/")) {
		window.location.assign("/sign-in");
	}
	if (!response.ok) throw new PortalApiError(body.err || getMessage().PORTAL_LOAD_FAILED, response.status);
	return body.data as T;
}

export type PortalLoad<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: T };

/** Loads `url`; `reload` fetches again. A later answer replaces an earlier one. */
export function usePortalData<T>(url: string): [PortalLoad<T>, () => void, (data: T) => void] {
	const [load, setLoad] = useState<PortalLoad<T>>({ state: "loading" });
	const latest = useRef(0);
	const reload = useCallback(() => {
		const id = ++latest.current;
		setLoad({ state: "loading" });
		portalApi<T>(url)
			.then((data) => {
				if (id === latest.current) setLoad({ state: "ready", data });
			})
			.catch((error: unknown) => {
				if (id === latest.current) setLoad({ state: "error", message: error instanceof Error ? error.message : getMessage().PORTAL_LOAD_FAILED });
			});
	}, [url]);
	useEffect(() => {
		reload();
	}, [reload]);
	const set = useCallback((data: T) => setLoad({ state: "ready", data }), []);
	return [load, reload, set];
}

export async function copyText(value: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(value);
		return true;
	} catch {
		return false;
	}
}

export function downloadText(content: string, fileName: string) {
	const url = URL.createObjectURL(new Blob([`${content}\n`], { type: "text/plain" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}
