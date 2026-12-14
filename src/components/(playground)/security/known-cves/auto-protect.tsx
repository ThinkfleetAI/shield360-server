"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import type { AutoPatchMode } from "@/lib/security/rasp/defaults-shared";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: virtual patching — the automatic protection switch on the
// Vulnerabilities page, with what the next run will do and which affected
// apps it cannot protect (lib/security/patch-feed/auto-protect.ts).

export type AutoProtectView = { mode: AutoPatchMode; pending: number; missing: { notBehindEdge: string[]; noSdk: string[] } };

const MUTED = "text-stone-500 dark:text-stone-400";
const MAX_LISTED = 8;
const listOf = (apps: string[]) => (apps.length > MAX_LISTED ? `${apps.slice(0, MAX_LISTED).join(", ")} +${apps.length - MAX_LISTED}` : apps.join(", "));

export default function AutoProtect({
	auto,
	canChange,
	commentMode,
	onChanged,
}: {
	auto: AutoProtectView;
	canChange: boolean;
	commentMode: "off" | "optional" | "required";
	onChanged: () => void;
}) {
	const m = getMessage();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [comment, setComment] = useState("");
	const on = auto.mode !== "off";
	const commentMissing = commentMode === "required" && !comment.trim();

	const save = async (next: boolean) => {
		setSaving(true);
		setError("");
		try {
			const response = await fetch("/api/security/virtual-patching/auto", {
				method: "PUT",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ mode: next ? "monitor" : "off", ...(comment.trim() ? { changeComment: comment.trim() } : {}) }),
			});
			const body = (await response.json().catch(() => ({}))) as { err?: string };
			if (!response.ok) {
				setError(body.err || m.KCVE_AUTO_SAVE_FAILED);
				return;
			}
			setComment("");
			onChanged();
		} catch {
			setError(m.KCVE_AUTO_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<section aria-label={m.KCVE_AUTO_TITLE} className="flex flex-col gap-1 rounded-lg border border-stone-200 p-3 text-sm dark:border-stone-800" data-testid="known-cves-auto">
			<div className="flex flex-wrap items-center gap-3">
				<Switch checked={on} onCheckedChange={(v) => void save(v)} disabled={!canChange || saving || commentMissing} aria-label={m.KCVE_AUTO_TITLE} />
				<span className="font-medium">{m.KCVE_AUTO_TITLE}</span>
				{canChange && commentMode !== "off" ? <Input className="h-8 max-w-64" value={comment} onChange={(e) => setComment(e.target.value)} placeholder={m.KCVE_AUTO_COMMENT} aria-label={m.KCVE_AUTO_COMMENT} /> : null}
			</div>
			<p className={MUTED}>{on ? m.KCVE_AUTO_ON : m.KCVE_AUTO_OFF}</p>
			{on && auto.pending > 0 ? <p className={MUTED}>{m.KCVE_AUTO_PENDING(auto.pending)}</p> : null}
			{auto.missing.notBehindEdge.length ? <p className="text-amber-700 dark:text-amber-400">{m.KCVE_AUTO_NOT_BEHIND_EDGE(listOf(auto.missing.notBehindEdge))}</p> : null}
			{auto.missing.noSdk.length ? <p className="text-amber-700 dark:text-amber-400">{m.KCVE_AUTO_NO_SDK(listOf(auto.missing.noSdk))}</p> : null}
			{error ? <p className="text-red-600 dark:text-red-400">{error}</p> : null}
		</section>
	);
}
