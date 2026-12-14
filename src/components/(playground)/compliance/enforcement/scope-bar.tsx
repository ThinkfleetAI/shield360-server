"use client";

/**
 * SHIELD: central policy — which policy is being edited: the organisation's
 * default, or the current environment's overrides of it. With Save and
 * Discard for the one being edited, and the read-only note for someone who
 * may only view it.
 */

import { Building2, Layers, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";
// SHIELD: change control — the change comment, when the organisation asks for one.
import { commentModeOf, useChangeControl } from "@/components/(playground)/compliance/change-control/api";
import { ChangeCommentField, commentMissing } from "@/components/(playground)/compliance/change-control/parts";

const TAB = "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50";
const ON = "bg-white text-stone-900 shadow-xs dark:bg-stone-800 dark:text-stone-100";
const OFF = "text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200";

/** actions: false when the page has its own Save (the one Policies page). */
export default function ScopeBar({ actions = true }: { actions?: boolean } = {}) {
	const m = getMessage();
	const { scope, setScope, organisation, environment, canEdit, dirty, saving, save, discard, removeAllOverrides, ownMap, comment, setComment } = useEnforcementPolicy();
	const [control] = useChangeControl();
	const commentMode = commentModeOf(control);
	const needsComment = commentMissing(commentMode, comment);
	const env = environment.state === "ready" ? environment.data : null;
	const overrideCount = scope === "environment" ? Object.keys(ownMap).length : 0;
	const withOverrides = organisation.state === "ready" ? organisation.data.environments.filter((e) => e.overrides > 0).length : 0;

	return (
		<div className="sticky top-0 z-10 space-y-2 rounded-lg border border-stone-200 bg-stone-50/95 p-3 backdrop-blur-sm dark:border-stone-800 dark:bg-stone-950/95">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.CENTRAL_POLICY_SCOPE_LABEL}</span>
					<div role="tablist" aria-label={m.CENTRAL_POLICY_SCOPE_LABEL} className="inline-flex rounded-lg bg-stone-200/70 p-0.5 dark:bg-stone-900">
						<button
							type="button"
							role="tab"
							aria-selected={scope === "organisation"}
							className={`${TAB} ${scope === "organisation" ? ON : OFF}`}
							onClick={() => setScope("organisation")}
						>
							<Building2 className="size-3.5" aria-hidden />
							{m.CENTRAL_POLICY_SCOPE_ORGANISATION}
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={scope === "environment"}
							disabled={environment.state === "error" && !env}
							title={environment.state === "error" ? environment.message : undefined}
							className={`${TAB} ${scope === "environment" ? ON : OFF}`}
							onClick={() => setScope("environment")}
						>
							<Layers className="size-3.5" aria-hidden />
							{env ? m.CENTRAL_POLICY_SCOPE_ENVIRONMENT(env.project.name, env.environment) : m.CENTRAL_POLICY_SCOPE_ENVIRONMENT_UNAVAILABLE}
						</button>
					</div>
					{scope === "environment" && env ? (
						<span className="text-xs text-stone-500 dark:text-stone-400">{m.CENTRAL_POLICY_SCOPE_OVERRIDE_COUNT(overrideCount)}</span>
					) : null}
				</div>
				<div className="flex items-center gap-2">
					{dirty ? <span className="text-xs font-medium text-amber-700 dark:text-amber-400">{m.CENTRAL_POLICY_UNSAVED}</span> : null}
					{scope === "environment" && env && Object.keys(env.overrides).length > 0 && !dirty ? (
						<Button size="sm" variant="ghost" disabled={!canEdit || saving || needsComment} onClick={removeAllOverrides}>
							{m.CENTRAL_POLICY_RESET_ALL}
						</Button>
					) : null}
					{actions ? (
						<>
							<Button size="sm" variant="outline" disabled={!dirty || saving} onClick={discard}>
								{m.CENTRAL_POLICY_DISCARD}
							</Button>
							<Button size="sm" disabled={!dirty || !canEdit || saving || needsComment} onClick={() => void save()}>
								{saving ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
								{m.CENTRAL_POLICY_SAVE}
							</Button>
						</>
					) : null}
				</div>
			</div>
			{canEdit && (dirty || (scope === "environment" && !!env && Object.keys(env.overrides).length > 0)) ? (
				<ChangeCommentField mode={commentMode} value={comment} onChange={setComment} disabled={saving} />
			) : null}
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{scope === "organisation"
					? `${m.CENTRAL_POLICY_SCOPE_ORGANISATION_HINT} ${m.CENTRAL_POLICY_ENVIRONMENTS_WITH_OVERRIDES(withOverrides)}`
					: m.CENTRAL_POLICY_SCOPE_ENVIRONMENT_HINT}
			</p>
			{(scope === "organisation" ? organisation.state === "ready" : !!env) && !canEdit ? (
				<p className="text-xs text-stone-600 dark:text-stone-300">{m.CENTRAL_POLICY_READ_ONLY}</p>
			) : null}
		</div>
	);
}
