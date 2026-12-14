"use client";

// SHIELD: query dashboards — the browser's calls to /api/query-dashboards and
// /api/query. Every call names the workspace the page belongs to; the server
// checks it (lib/query-dashboards/server.ts).

import getMessage from "@/constants/messages";
import type { DashboardDefinition, Panel } from "@/lib/query-dashboards/definition";
import type { WorkspaceId } from "@/lib/workspaces/catalog";

export type DashboardSummary = { id: string; workspace: WorkspaceId; title: string; description: string; panels: number; starter: boolean; version: number; updatedAt: string };
export type DashboardView = DashboardSummary & { definition: DashboardDefinition; createdAt: string };

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; err: string; code?: string; panel?: string };

async function call<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
	try {
		const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers || {}) } });
		const body = await res.json().catch(() => ({}));
		if (!res.ok) return { ok: false, status: res.status, err: body?.err || getMessage().QD_FAILED, code: body?.code, panel: body?.panel };
		return { ok: true, data: body.data as T };
	} catch {
		return { ok: false, status: 0, err: getMessage().QD_FAILED };
	}
}

const q = (workspace: WorkspaceId) => `workspace=${encodeURIComponent(workspace)}`;

export const listDashboards = (workspace: WorkspaceId) =>
	call<{ dashboards: DashboardSummary[]; canCreate: boolean; canEdit: boolean; canDelete: boolean }>(`/api/query-dashboards?${q(workspace)}`);

export const getDashboard = (workspace: WorkspaceId, id: string) =>
	call<{ dashboard: DashboardView; canEdit: boolean; canDelete: boolean }>(`/api/query-dashboards/${encodeURIComponent(id)}?${q(workspace)}`);

export const createDashboard = (workspace: WorkspaceId, body: { title: string; description?: string; definition?: DashboardDefinition } | { starter: true }) =>
	call<DashboardView>("/api/query-dashboards", { method: "POST", body: JSON.stringify({ workspace, ...body }) });

export const saveDashboard = (workspace: WorkspaceId, id: string, body: { title: string; description: string; definition: DashboardDefinition; version: number }) =>
	call<DashboardView>(`/api/query-dashboards/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ workspace, ...body }) });

export const deleteDashboard = (workspace: WorkspaceId, id: string) => call<{ id: string }>(`/api/query-dashboards/${encodeURIComponent(id)}?${q(workspace)}`, { method: "DELETE" });

export const appendPanel = (workspace: WorkspaceId, id: string, panel: Panel) =>
	call<DashboardView>(`/api/query-dashboards/${encodeURIComponent(id)}/panels`, { method: "POST", body: JSON.stringify({ workspace, panel }) });

