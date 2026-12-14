"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useModuleAccess } from "@/features/module-access";
import { getCurrentUserId } from "@/selectors/user";
import { useRootStore } from "@/store";
import {
	availableWorkspaces,
	isWorkspaceId,
	startingWorkspace,
	type WorkspaceAvailability,
	type WorkspaceId,
} from "@/lib/workspaces/catalog";
// SHIELD: workspace isolation — one owner per page (lib/workspaces/routes.ts).
import { workspaceOfRoute } from "@/lib/workspaces/routes";

// SHIELD: workspaces — which workspace the sidebar shows. The page decides when
// it belongs to one workspace; otherwise (Settings, Home, a page two
// workspaces share) the last one chosen stays, remembered per person in this
// browser. Presentation only: the server still checks every request.

export type WorkspaceState = {
	enabled: boolean;
	current: WorkspaceId | null;
	available: WorkspaceAvailability[];
	select: (id: WorkspaceId) => void;
};

const OFF: WorkspaceState = { enabled: false, current: null, available: [], select: () => {} };

const WorkspaceContext = createContext<WorkspaceState>(OFF);

export const workspaceStorageKey = (userId?: string | null) => (userId ? `shield360:workspace:${userId}` : null);

function readStored(key: string | null): string | null {
	if (!key) return null;
	try {
		return window.localStorage.getItem(key);
	} catch {
		return null;
	}
}

function writeStored(key: string | null, id: WorkspaceId) {
	if (!key) return;
	try {
		window.localStorage.setItem(key, id);
	} catch {
		// Storage blocked: the choice lasts until the page reloads.
	}
}

function ActiveWorkspaces({ children }: { children: ReactNode }) {
	const pathname = usePathname();
	const moduleAccess = useModuleAccess();
	const userId = useRootStore(getCurrentUserId);
	const key = workspaceStorageKey(userId);
	const [chosen, setChosen] = useState<WorkspaceId | null>(null);

	const roleView = moduleAccess.roleView ?? (moduleAccess.auditor ? "auditor" : null);
	const available = useMemo(
		() => availableWorkspaces({ holds: (module) => moduleAccess.holds(module), roleView, granted: moduleAccess.workspaces }),
		[moduleAccess, roleView]
	);

	useEffect(() => {
		const stored = readStored(key);
		if (isWorkspaceId(stored)) setChosen(stored);
	}, [key]);

	const fromPath = workspaceOfRoute(pathname || "/");
	const pageWorkspace = fromPath && available.some((entry) => entry.id === fromPath) ? fromPath : null;

	useEffect(() => {
		if (pageWorkspace && pageWorkspace !== chosen) {
			setChosen(pageWorkspace);
			writeStored(key, pageWorkspace);
		}
	}, [pageWorkspace, chosen, key]);

	const select = useCallback(
		(id: WorkspaceId) => {
			setChosen(id);
			writeStored(key, id);
		},
		[key]
	);

	const current = pageWorkspace ?? startingWorkspace(available, chosen);
	const value = useMemo<WorkspaceState>(() => ({ enabled: true, current, available, select }), [current, available, select]);
	return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function WorkspacesProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
	if (!enabled) return <>{children}</>;
	return <ActiveWorkspaces>{children}</ActiveWorkspaces>;
}

export const useWorkspace = () => useContext(WorkspaceContext);
