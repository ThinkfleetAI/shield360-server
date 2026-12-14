"use client";

/**
 * SHIELD: central policy — what the enforcement tabs on Compliance → Policies
 * share: the organisation's policy, the current environment's overrides, which
 * of the two is being edited, the unsaved drafts of each, and saving.
 *
 * Every setting is one key of a flat map (see enforcement-settings.ts). At the
 * organisation scope a key's value is the organisation's; at the environment
 * scope it is the override when there is one, otherwise the organisation's
 * (inherited). Resetting a key removes the override. Nothing here decides
 * what may be changed: the routes check permissions and validate everything.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import getMessage from "@/constants/messages";
import {
	type EnforcementSettings,
	type EnforcementValue,
	canonicalSettingsJson,
	effectiveSettings,
	REQUIRED_KEYS,
} from "@/lib/platform/collector/enforcement-settings";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
// SHIELD: change control — a save may be submitted for approval instead of applied.
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { notifyChangeControl } from "@/components/(playground)/compliance/change-control/api";

export const ORG_POLICY_URL = "/api/compliance/enforcement-policy";
export const ENV_POLICY_URL = "/api/compliance/enforcement-policy/environment";

export type Scope = "organisation" | "environment";

export type OrganisationPolicy = {
	organisationId: string;
	settings: EnforcementSettings;
	updatedAt: string | null;
	canEdit: boolean;
	environments: { databaseConfigId: string; environment: string; projectName: string | null; overrides: number }[];
};

export type EnvironmentPolicy = {
	databaseConfigId: string;
	environment: string;
	databaseName: string;
	project: { id: string; name: string };
	overrides: EnforcementSettings;
	organisationSettings: EnforcementSettings;
	updatedAt: string | null;
	canEdit: boolean;
};

type Load<T> = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: T };

class PolicyApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

async function policyApi<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as T & { err?: string };
	if (!response.ok) throw new PolicyApiError(body.err || getMessage().CENTRAL_POLICY_LOAD_FAILED, response.status);
	return body;
}

const loadOf = <T,>(err: unknown): Load<T> => {
	const message = err instanceof Error ? err.message : getMessage().CENTRAL_POLICY_LOAD_FAILED;
	return err instanceof PolicyApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message };
};

export type EnforcementPolicyState = {
	scope: Scope;
	setScope: (scope: Scope) => void;
	organisation: Load<OrganisationPolicy>;
	environment: Load<EnvironmentPolicy>;
	/** Loading, forbidden or failed for the scope being edited; null once it is ready. */
	blocking: Load<unknown> | null;
	canEdit: boolean;
	saving: boolean;
	dirty: boolean;
	/** The settings that apply at this scope, drafts included — for previews and resolution. */
	effective: EnforcementSettings;
	/** The organisation's saved settings: what an environment inherits. */
	inherited: EnforcementSettings;
	/** The value this scope shows for a key (an environment's inherited value when not overridden). */
	value: (key: string) => EnforcementValue | undefined;
	/** The value set at this scope only (undefined when inherited, or unset at the organisation). */
	own: (key: string) => EnforcementValue | undefined;
	/** Every key set at this scope, drafts included: the organisation's map, or the environment's overrides. */
	ownMap: EnforcementSettings;
	isOverridden: (key: string) => boolean;
	/** Whether this key can be reset: an override, or an optional organisation setting. */
	canReset: (key: string) => boolean;
	/** Every key saved at this scope: the organisation's map, or the environment's overrides. */
	savedMap: EnforcementSettings;
	/** The settings that apply at this scope as saved, without drafts: what enforces right now. */
	savedEffective: EnforcementSettings;
	set: (key: string, value: EnforcementValue) => void;
	reset: (key: string) => void;
	/** SHIELD: custom data kinds — several keys in one draft update: a value sets a key, undefined resets it. */
	setMany: (changes: Record<string, EnforcementValue | undefined>) => void;
	/** Saves this scope's draft. Resolves with what happened, for a page-level save to report. */
	save: () => Promise<SaveResult>;
	discard: () => void;
	removeAllOverrides: () => void;
	reload: () => void;
	/** Puts a whole map in the environment's draft and switches to it: an AI analyst suggestion, filled in for review. Saves nothing. */
	fillEnvironmentDraft: (overrides: EnforcementSettings) => void;
	/** SHIELD: change control — the comment the next save carries. */
	comment: string;
	setComment: (comment: string) => void;
};

/** What one save did: saved, submitted for approval (nothing changed yet), or failed with a message. */
export type SaveResult = { ok: boolean; submitted?: boolean; message?: string };

const EnforcementContext = createContext<EnforcementPolicyState | null>(null);

export function useEnforcementPolicy(): EnforcementPolicyState {
	const state = useContext(EnforcementContext);
	if (!state) throw new Error("useEnforcementPolicy needs an EnforcementPolicyProvider");
	return state;
}

const TOAST_ID = "enforcement-policy";

export function EnforcementPolicyProvider({ children }: { children: React.ReactNode }) {
	const m = getMessage();
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const currentEnvironment = useRootStore(getCurrentProjectEnvironment);
	const scopeKey = `${project?.id || ""}|${currentEnvironment || ""}`;

	const [scope, setScope] = useState<Scope>("organisation");
	const [organisation, setOrganisation] = useState<Load<OrganisationPolicy>>({ state: "loading" });
	const [environment, setEnvironment] = useState<Load<EnvironmentPolicy>>({ state: "loading" });
	const [orgDraft, setOrgDraft] = useState<EnforcementSettings | null>(null);
	const [envDraft, setEnvDraft] = useState<EnforcementSettings | null>(null);
	const [saving, setSaving] = useState(false);
	const [comment, setComment] = useState("");
	const latest = useRef(0);

	const reload = useCallback(() => {
		const id = ++latest.current;
		setOrganisation({ state: "loading" });
		setEnvironment({ state: "loading" });
		setOrgDraft(null);
		setEnvDraft(null);
		policyApi<OrganisationPolicy>(ORG_POLICY_URL)
			.then((data) => id === latest.current && setOrganisation({ state: "ready", data }))
			.catch((err) => id === latest.current && setOrganisation(loadOf(err)));
		policyApi<EnvironmentPolicy>(ENV_POLICY_URL)
			.then((data) => id === latest.current && setEnvironment({ state: "ready", data }))
			.catch((err) => id === latest.current && setEnvironment(loadOf(err)));
	}, []);

	// The organisation or project changed: the environment overrides are another environment's.
	useEffect(() => {
		reload();
	}, [reload, scopeKey]);

	const orgSaved = organisation.state === "ready" ? organisation.data.settings : null;
	const envSaved = environment.state === "ready" ? environment.data.overrides : null;
	const inherited = useMemo(
		() => orgSaved ?? (environment.state === "ready" ? environment.data.organisationSettings : {}),
		[orgSaved, environment]
	);
	const orgCurrent = orgDraft ?? orgSaved ?? {};
	const envCurrent = envDraft ?? envSaved ?? {};

	const effective = useMemo(
		() => (scope === "organisation" ? effectiveSettings(orgCurrent) : effectiveSettings(inherited, envCurrent)),
		[scope, orgCurrent, inherited, envCurrent]
	);

	const current = scope === "organisation" ? organisation : environment;
	const blocking = current.state === "ready" ? null : current;
	const canEdit = current.state === "ready" && current.data.canEdit;
	const dirty =
		scope === "organisation"
			? orgDraft !== null && canonicalSettingsJson(orgDraft) !== canonicalSettingsJson(orgSaved ?? {})
			: envDraft !== null && canonicalSettingsJson(envDraft) !== canonicalSettingsJson(envSaved ?? {});

	const own = useCallback((key: string) => (scope === "organisation" ? orgCurrent[key] : envCurrent[key]), [scope, orgCurrent, envCurrent]);
	const value = useCallback(
		(key: string) => (scope === "organisation" ? orgCurrent[key] : envCurrent[key] !== undefined ? envCurrent[key] : inherited[key]),
		[scope, orgCurrent, envCurrent, inherited]
	);
	const isOverridden = useCallback((key: string) => scope === "environment" && envCurrent[key] !== undefined, [scope, envCurrent]);
	const canReset = useCallback(
		(key: string) => (scope === "environment" ? envCurrent[key] !== undefined : orgCurrent[key] !== undefined && !REQUIRED_KEYS.includes(key)),
		[scope, envCurrent, orgCurrent]
	);

	const set = useCallback(
		(key: string, next: EnforcementValue) => {
			if (scope === "organisation") setOrgDraft({ ...orgCurrent, [key]: next });
			else setEnvDraft({ ...envCurrent, [key]: next });
		},
		[scope, orgCurrent, envCurrent]
	);
	const reset = useCallback(
		(key: string) => {
			const source = scope === "organisation" ? orgCurrent : envCurrent;
			if (scope === "organisation" && REQUIRED_KEYS.includes(key)) return;
			const nextMap = { ...source };
			delete nextMap[key];
			if (scope === "organisation") setOrgDraft(nextMap);
			else setEnvDraft(nextMap);
		},
		[scope, orgCurrent, envCurrent]
	);

	const setMany = useCallback(
		(changes: Record<string, EnforcementValue | undefined>) => {
			const nextMap = { ...(scope === "organisation" ? orgCurrent : envCurrent) };
			for (const [key, next] of Object.entries(changes)) {
				if (next !== undefined) nextMap[key] = next;
				else if (!(scope === "organisation" && REQUIRED_KEYS.includes(key))) delete nextMap[key];
			}
			if (scope === "organisation") setOrgDraft(nextMap);
			else setEnvDraft(nextMap);
		},
		[scope, orgCurrent, envCurrent]
	);

	const discard = useCallback(() => {
		if (scope === "organisation") setOrgDraft(null);
		else setEnvDraft(null);
	}, [scope]);

	const write = useCallback(
		async (method: "PUT" | "DELETE", body?: unknown, success = m.CENTRAL_POLICY_SAVED): Promise<SaveResult> => {
			setSaving(true);
			toast.loading(m.SAVING, { id: TOAST_ID });
			// SHIELD: change control — the comment rides beside the settings.
			const withComment = comment.trim() ? { ...((body as object) || {}), [CHANGE_COMMENT_FIELD]: comment.trim() } : body;
			try {
				if (scope === "organisation") {
					const data = await policyApi<OrganisationPolicy & { submittedForApproval?: boolean }>(ORG_POLICY_URL, { method, body: JSON.stringify(withComment) });
					setComment("");
					// Submitted for approval: nothing changed yet; the draft is now the pending change.
					if (data.submittedForApproval) {
						setOrgDraft(null);
						notifyChangeControl();
						toast.success(m.CHANGE_SUBMITTED_TOAST, { id: TOAST_ID });
						return { ok: true, submitted: true };
					}
					setOrganisation({ state: "ready", data });
					setOrgDraft(null);
					// What the environment inherits changed with it.
					policyApi<EnvironmentPolicy>(ENV_POLICY_URL)
						.then((env) => setEnvironment({ state: "ready", data: env }))
						.catch(() => undefined);
				} else {
					const data = await policyApi<EnvironmentPolicy & { submittedForApproval?: boolean }>(ENV_POLICY_URL, {
						method,
						body: withComment === undefined ? undefined : JSON.stringify(withComment),
					});
					setComment("");
					if (data.submittedForApproval) {
						setEnvDraft(null);
						notifyChangeControl();
						toast.success(m.CHANGE_SUBMITTED_TOAST, { id: TOAST_ID });
						return { ok: true, submitted: true };
					}
					setEnvironment({ state: "ready", data });
					setEnvDraft(null);
				}
				notifyChangeControl();
				toast.success(success, { id: TOAST_ID });
				return { ok: true };
			} catch (err) {
				const message = err instanceof Error ? err.message : m.OPERATION_FAILED;
				toast.error(message, { id: TOAST_ID });
				return { ok: false, message };
			} finally {
				setSaving(false);
			}
		},
		[scope, m, comment]
	);

	const save = useCallback(
		() => (scope === "organisation" ? write("PUT", { settings: orgCurrent }) : write("PUT", { overrides: envCurrent })),
		[scope, orgCurrent, envCurrent, write]
	);

	const savedMap = useMemo(() => (scope === "organisation" ? orgSaved ?? {} : envSaved ?? {}), [scope, orgSaved, envSaved]);
	const savedEffective = useMemo(
		() => (scope === "organisation" ? effectiveSettings(orgSaved ?? {}) : effectiveSettings(inherited, envSaved ?? {})),
		[scope, orgSaved, envSaved, inherited]
	);

	const removeAllOverrides = useCallback(() => {
		if (scope === "environment") void write("DELETE", undefined, m.CENTRAL_POLICY_OVERRIDES_REMOVED);
	}, [scope, write, m]);

	const fillEnvironmentDraft = useCallback((overrides: EnforcementSettings) => {
		setScope("environment");
		setEnvDraft({ ...overrides });
	}, []);

	const state: EnforcementPolicyState = {
		scope,
		setScope,
		organisation,
		environment,
		blocking,
		canEdit,
		saving,
		dirty,
		effective,
		inherited,
		value,
		own,
		ownMap: scope === "organisation" ? orgCurrent : envCurrent,
		savedMap,
		savedEffective,
		isOverridden,
		canReset,
		set,
		reset,
		setMany,
		save,
		discard,
		removeAllOverrides,
		reload,
		fillEnvironmentDraft,
		comment,
		setComment,
	};
	return <EnforcementContext.Provider value={state}>{children}</EnforcementContext.Provider>;
}
