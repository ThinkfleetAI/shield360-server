"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import type { AutoPromoteMode } from "@/lib/security/rasp/defaults-shared";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: virtual patching — the opt-in switch for automatic promotion
// monitor -> block of known exploited CVEs on the Vulnerabilities page, with
// what it does and what it did (lib/security/patch-feed/promote.ts).

export type AutoPromoteView = { mode: AutoPromoteMode; promoted: number; demoted: number };

const MUTED = "text-stone-500 dark:text-stone-400";

export default function AutoPromote({
	promote,
	canChange,
	commentMode,
	onChanged,
}: {
	promote: AutoPromoteView;
	canChange: boolean;
	commentMode: "off" | "optional" | "required";
	onChanged: () => void;
}) {
	const m = getMessage();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [comment, setComment] = useState("");
	const on = promote.mode !== "off";
	const commentMissing = commentMode === "required" && !comment.trim();

	const save = async (next: boolean) => {
		setSaving(true);
		setError("");
		try {
			const response = await fetch("/api/security/virtual-patching/auto-promote", {
				method: "PUT",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ mode: next ? "kev" : "off", ...(comment.trim() ? { changeComment: comment.trim() } : {}) }),
			});
			const body = (await response.json().catch(() => ({}))) as { err?: string };
			if (!response.ok) {
				setError(body.err || m.KCVE_PROMOTE_SAVE_FAILED);
				return;
			}
			setComment("");
			onChanged();
		} catch {
			setError(m.KCVE_PROMOTE_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<section aria-label={m.KCVE_PROMOTE_TITLE} className="flex flex-col gap-1 rounded-lg border border-stone-200 p-3 text-sm dark:border-stone-800" data-testid="known-cves-promote">
			<div className="flex flex-wrap items-center gap-3">
				<Switch checked={on} onCheckedChange={(v) => void save(v)} disabled={!canChange || saving || commentMissing} aria-label={m.KCVE_PROMOTE_TITLE} />
				<span className="font-medium">{m.KCVE_PROMOTE_TITLE}</span>
				{canChange && commentMode !== "off" ? <Input className="h-8 max-w-64" value={comment} onChange={(e) => setComment(e.target.value)} placeholder={m.KCVE_AUTO_COMMENT} aria-label={m.KCVE_AUTO_COMMENT} /> : null}
			</div>
			<p className={MUTED}>{on ? m.KCVE_PROMOTE_ON : m.KCVE_PROMOTE_OFF}</p>
			{promote.promoted > 0 || promote.demoted > 0 ? <p className={MUTED}>{m.KCVE_PROMOTE_STATUS(promote.promoted, promote.demoted)}</p> : null}
			{error ? <p className="text-red-600 dark:text-red-400">{error}</p> : null}
		</section>
	);
}
