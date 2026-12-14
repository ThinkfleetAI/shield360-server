"use client";

// SHIELD: migration — the browser's calls to /api/telemetry/migration. The
// server re-reads and re-plans the export on every call; nothing here is trusted.

import getMessage from "@/constants/messages";
import type { AiRequestItem, AiResultItem, ImportResult, ImportSelection, MigrationPlan } from "@/lib/migration/types";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; err: string; code?: string };

async function call<T>(url: string, body: unknown): Promise<ApiResult<T>> {
	try {
		const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
		const json = await res.json().catch(() => ({}));
		if (!res.ok) return { ok: false, status: res.status, err: json?.err || getMessage().MIG_FAILED, code: json?.code };
		return { ok: true, data: json.data as T };
	} catch {
		return { ok: false, status: 0, err: getMessage().MIG_FAILED };
	}
}

export type Preview = { plan: MigrationPlan; collectorConfig: string };

export const previewExport = (document: string) => call<Preview>("/api/telemetry/migration/preview", { document });

export const pullFromDatadog = (body: { site: string; apiKey: string; appKey: string; dashboards: boolean; monitors: boolean; slos: boolean }) =>
	call<Preview & { document: string }>("/api/telemetry/migration/datadog", body);

export const translateWithAi = (items: AiRequestItem[]) => call<{ results: AiResultItem[] }>("/api/telemetry/migration/ai", { items });

export const importExport = (document: string, selection: ImportSelection, aiTranslations: Record<string, string>) =>
	call<ImportResult>("/api/telemetry/migration/import", { document, selection, aiTranslations });
