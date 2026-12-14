"use client";

// SHIELD: security rules engine — every version of the rule set, what changed
// in each (secrets redacted by the server), and one-click rollback: the old
// rules become a new version through the same guardrails and change control.

import { useCallback, useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { RuleSetVersionView } from "@/lib/security/rules/store";
import type { AppSettingChange } from "@/lib/security/rules/overrides";
import { api } from "./rule-text";
import SettingChangesDialog from "./setting-changes-dialog";

export default function RulesHistory({ canEdit, commentMode, onRolledBack }: { canEdit: boolean; commentMode: "off" | "optional" | "required"; onRolledBack: () => void }) {
	const m = getMessage();
	const [versions, setVersions] = useState<RuleSetVersionView[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<number | null>(null);
	const [confirm, setConfirm] = useState<{ version: number; body: Record<string, unknown>; changes: AppSettingChange[]; digest: string } | null>(null);

	const load = useCallback(async () => {
		const res = await api<{ versions: RuleSetVersionView[] }>("GET", "/api/security/rules/versions");
		if (res.ok) setVersions(res.data.versions);
		else setError(res.err);
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	const rollback = async (version: number) => {
		let changeComment: string | undefined;
		if (commentMode !== "off") {
			const text = window.prompt(m.SR_ROLLBACK_COMMENT(version)) ?? "";
			if (commentMode === "required" && !text.trim()) return;
			changeComment = text.trim() || undefined;
		} else if (!window.confirm(m.SR_ROLLBACK_CONFIRM(version))) return;
		await send(version, changeComment ? { changeComment } : {});
	};

	const send = async (version: number, body: Record<string, unknown>) => {
		setBusy(version);
		const res = await api<{ version?: number; submittedForApproval?: boolean }>("POST", `/api/security/rules/versions/${version}/rollback`, body);
		setBusy(null);
		if (!res.ok) {
			// A rollback that needs RASP settings changed asks first, like a save.
			if (res.status === 409 && res.data?.code === "confirm_setting_changes" && Array.isArray(res.data.settingChanges) && typeof res.data.digest === "string") {
				setConfirm({ version, body, changes: res.data.settingChanges as AppSettingChange[], digest: res.data.digest });
				return;
			}
			setConfirm(null);
			return toast.error(res.err);
		}
		setConfirm(null);
		toast.success(res.data.submittedForApproval ? m.SR_SUBMITTED : m.SR_ROLLED_BACK(version));
		await load();
		onRolledBack();
	};

	if (error) return <p role="alert" className="text-sm text-error-primary">{error}</p>;
	if (!versions) return <p className="text-sm text-tertiary">{m.SR_LOADING}</p>;
	if (!versions.length) return <p className="text-sm text-tertiary">{m.SR_HISTORY_EMPTY}</p>;
	return (
		<ol className="flex flex-col gap-3">
			{confirm ? (
				<SettingChangesDialog
					changes={confirm.changes}
					saving={busy !== null}
					onCancel={() => setConfirm(null)}
					onConfirm={() => void send(confirm.version, { ...confirm.body, confirmSettingChanges: confirm.digest })}
				/>
			) : null}
			{versions.map((v) => (
				<li key={v.version} className="flex flex-col gap-2 rounded-xl p-4 ring-1 ring-border-secondary">
					<div className="flex flex-wrap items-center gap-2">
						<span className="font-mono text-sm font-semibold text-text-primary">v{v.version}</span>
						{v.current ? (
							<Badge size="sm" color="success">
								{m.SR_HISTORY_CURRENT}
							</Badge>
						) : null}
						<Badge size="sm" color="gray">
							{m.SR_CHANGE_LABELS[v.change] ?? v.change}
						</Badge>
						{v.rolledBackFromVersion ? <span className="text-xs text-tertiary">{m.SR_HISTORY_FROM(v.rolledBackFromVersion)}</span> : null}
						<span className="text-xs text-tertiary">
							{m.SR_HISTORY_BY(v.changedBy ?? m.SR_SOMEONE, new Date(v.createdAt).toLocaleString())}
							{v.approvedBy ? ` · ${m.SR_HISTORY_APPROVED(v.approvedBy)}` : ""}
						</span>
						{!v.current ? (
							<Button className="ml-auto" size="xs" color="secondary" iconLeading={RotateCcw} isDisabled={!canEdit} isLoading={busy === v.version} onPress={() => void rollback(v.version)}>
								{m.SR_ROLLBACK}
							</Button>
						) : null}
					</div>
					{v.comment ? <p className="text-sm text-text-secondary">{v.comment}</p> : null}
					{v.diff.length ? (
						<details>
							<summary className="cursor-pointer text-xs text-tertiary">{m.SR_HISTORY_DIFF(v.diff.length)}</summary>
							<ul className="mt-2 flex flex-col gap-1 font-mono text-xs">
								{v.diff.map((d, i) => (
									<li key={i} className="break-all text-text-secondary">
										<span className="text-tertiary">{d.path}</span> {d.redacted ? m.SR_REDACTED : `${d.before ?? "—"} → ${d.after ?? "—"}`}
									</li>
								))}
							</ul>
						</details>
					) : null}
				</li>
			))}
		</ol>
	);
}
