"use client";

// SHIELD: cost behind everything — one read of a page's entity costs. The
// caller passes a URL only once its list has rendered (cost columns load
// after the list), and the URL holds the page's ids sorted, so re-sorting or
// filtering the same rows does not read again. A refusal (the role or the
// workspace does not include costs) is "denied", not an error.

import { useEffect, useState } from "react";
import type { EntityCostReport } from "@/lib/platform/cost/entity-cost-shared";
import { getRequestHeaders } from "@/utils/api";

export type EntityCostState = "idle" | "loading" | "ok" | "denied" | "error";

export function useEntityCosts(url: string | null): { state: EntityCostState; report: EntityCostReport | null } {
	const [result, setResult] = useState<{ url: string | null; state: EntityCostState; report: EntityCostReport | null }>({ url: null, state: "idle", report: null });
	useEffect(() => {
		if (!url) {
			setResult({ url: null, state: "idle", report: null });
			return;
		}
		const controller = new AbortController();
		setResult({ url, state: "loading", report: null });
		fetch(url, { headers: getRequestHeaders(), signal: controller.signal, cache: "no-store" })
			.then(async (res) => {
				if (res.status === 401 || res.status === 402 || res.status === 403) return setResult({ url, state: "denied", report: null });
				const json = (await res.json().catch(() => ({}))) as { data?: EntityCostReport };
				const report = json.data && typeof json.data.costs === "object" && json.data.costs !== null ? json.data : null;
				setResult(res.ok && report ? { url, state: "ok", report } : { url, state: "error", report: null });
			})
			.catch(() => {
				if (!controller.signal.aborted) setResult({ url, state: "error", report: null });
			});
		return () => controller.abort();
	}, [url]);
	// A URL that changed this render has not been read yet.
	return result.url === url ? { state: result.state, report: result.report } : { state: url ? "loading" : "idle", report: null };
}
