// SHIELD: model testing — the screens' calls to /api/governance/model-testing.
// The environment travels in the request headers (getRequestHeaders), never
// in the URL or body.

import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

export const API = "/api/governance/model-testing";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; err: string; status: number };

export async function call<T>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown): Promise<ApiResult<T>> {
	const m = getMessage();
	try {
		const response = await fetch(url, {
			method,
			headers: getRequestHeaders(body === undefined ? {} : { "Content-Type": "application/json" }),
			body: body === undefined ? undefined : JSON.stringify(body),
			cache: "no-store",
		});
		const json = (await response.json().catch(() => null)) as { data?: T; err?: string } | null;
		if (!response.ok) return { ok: false, err: json?.err || m.MODEL_TESTING_REQUEST_FAILED, status: response.status };
		return { ok: true, data: json?.data as T };
	} catch {
		return { ok: false, err: m.MODEL_TESTING_REQUEST_FAILED, status: 0 };
	}
}

/** Downloads a register export (GET) as the file the route names. */
export async function download(url: string, fallbackName: string): Promise<boolean> {
	try {
		const response = await fetch(url, { headers: getRequestHeaders(), cache: "no-store" });
		if (!response.ok) return false;
		const blob = await response.blob();
		const filename = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || fallbackName;
		const href = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = href;
		anchor.download = filename;
		anchor.click();
		URL.revokeObjectURL(href);
		return true;
	} catch {
		return false;
	}
}

/** Reads a file the person picked, in the browser. */
export const readText = (file: File) =>
	new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result ?? ""));
		reader.onerror = () => reject(reader.error);
		reader.readAsText(file);
	});
