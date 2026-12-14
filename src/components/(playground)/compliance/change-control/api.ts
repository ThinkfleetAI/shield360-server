"use client";

/**
 * SHIELD: change control — what the screens share: the API helper (which
 * keeps the status, so a save answered 202 reads as "submitted for
 * approval"), the organisation's settings as a hook, and an event the save
 * flows send so every banner and badge reads them again.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import getMessage from "@/constants/messages";
import type { ChangeControlSettings, FreezeSettings, PendingChangeView, PolicyVersionView } from "@/lib/platform/change-control/types";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";

export const CHANGE_CONTROL_URL = "/api/compliance/change-control";

export class ChangeApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code?: string
	) {
		super(message);
	}
}

/** The body and status of a request; throws ChangeApiError for anything not ok. */
export async function changeApi<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as T & { err?: string; code?: string };
	if (!response.ok) throw new ChangeApiError(body.err || getMessage().CHANGE_LOAD_FAILED, response.status, body.code);
	return { status: response.status, body };
}

export type ChangeControlView = {
	settings: ChangeControlSettings;
	freeze: FreezeSettings & { inForce: boolean; stopsYou: boolean };
	pendingCount: number;
	canManage: boolean;
	canApprove: boolean;
	members?: { userId: string; email: string | null; name: string | null }[];
};

export type ChangeList = { changes: PendingChangeView[] };
export type VersionList = { versions: PolicyVersionView[]; canRevert: boolean };
export type SubmittedBody = { submittedForApproval?: boolean; pendingChange?: PendingChangeView };

export type Load<T> = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: T };

export const loadOf = <T,>(err: unknown): Load<T> => {
	const message = err instanceof Error ? err.message : getMessage().CHANGE_LOAD_FAILED;
	return err instanceof ChangeApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message };
};

const EVENT = "shield360:change-control";

/** Tells every banner, badge and list on the page to read again: a change was saved, submitted or decided. */
export function notifyChangeControl() {
	if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

/** Loads `url`, again when the project or environment changes or a change is made anywhere on the page. */
export function useChangeData<T>(url: string | null): [Load<T>, () => void] {
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const scopeKey = `${project?.id || ""}|${environment || ""}`;
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const latest = useRef(0);
	const fetchNow = useCallback(() => {
		if (!url) return;
		const id = ++latest.current;
		changeApi<T>(url)
			.then(({ body }) => id === latest.current && setLoad({ state: "ready", data: body }))
			.catch((err: unknown) => id === latest.current && setLoad(loadOf(err)));
	}, [url]);
	useEffect(() => {
		setLoad({ state: "loading" });
		fetchNow();
	}, [fetchNow, scopeKey]);
	useEffect(() => {
		window.addEventListener(EVENT, fetchNow);
		return () => window.removeEventListener(EVENT, fetchNow);
	}, [fetchNow]);
	return [load, fetchNow];
}

/** The organisation's change-control settings, freeze and pending count. */
export function useChangeControl(): [Load<ChangeControlView>, () => void] {
	return useChangeData<ChangeControlView>(CHANGE_CONTROL_URL);
}

/** The comment mode to ask with, "off" until the settings are in. */
export function commentModeOf(load: Load<ChangeControlView>) {
	return load.state === "ready" ? load.data.settings.commentMode : "off";
}

export function when(value: string | null | undefined): string {
	if (!value) return "";
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}
