"use client";

// SHIELD: licensing — Settings → Licence → Revocation list. Shows the signed
// licence revocation list in force, any list that was ignored and why, the
// online refresh setting, and lets a licence admin add a newer list.
// Presentation only: PUT /api/license/revocations checks who may and verifies
// the list.

import { useRef, useState, type ChangeEvent } from "react";
import { AlertTriangle, FileUp, ListX, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import type { LicenseRevocationStatus } from "@/lib/licensing/types";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const TOAST_ID = "license-revocations";
const MAX_FILE_BYTES = 4 * 1024 * 1024;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-1">
			<dt className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="text-sm text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

export default function LicenseRevocations({
	status,
	busy,
	onChanged,
}: {
	status: LicenseRevocationStatus | undefined;
	busy: boolean;
	onChanged: () => void;
}) {
	const m = getMessage();
	const fileInput = useRef<HTMLInputElement>(null);
	const [list, setList] = useState("");
	const { fireRequest: save, isLoading: isSaving } = useFetchWrapper<unknown>();
	const disabled = busy || isSaving;

	const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		if (file.size > MAX_FILE_BYTES) {
			toast.error(m.LICENSE_REVOCATIONS_FILE_TOO_LARGE, { id: TOAST_ID });
			return;
		}
		try {
			setList((await file.text()).trim());
		} catch {
			toast.error(m.LICENSE_FILE_READ_FAILED, { id: TOAST_ID });
		}
	};

	const handleUpload = () => {
		const value = list.trim();
		if (!value) {
			toast.error(m.LICENSE_REVOCATIONS_UPLOAD_EMPTY, { id: TOAST_ID });
			return;
		}
		toast.loading(m.SAVING, { id: TOAST_ID });
		save({
			requestType: "PUT",
			url: "/api/license/revocations",
			body: JSON.stringify({ list: value }),
			successCb: () => {
				setList("");
				toast.success(m.LICENSE_REVOCATIONS_UPLOADED, { id: TOAST_ID });
				onChanged();
			},
			failureCb: (err?: string) => toast.error(err || m.LICENSE_REVOCATIONS_SAVE_FAILED, { id: TOAST_ID }),
		});
	};

	const inForce = status?.list ?? null;
	const problems = status?.problems ?? [];

	return (
		<Card>
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<ListX className="h-4 w-4" />
					{m.LICENSE_REVOCATIONS_TITLE}
				</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.LICENSE_REVOCATIONS_HELP}</p>
				{problems.map((problem) => (
					<p key={`${problem.source}-${problem.reason}`} role="alert" className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-300">
						<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
						{m.LICENSE_REVOCATIONS_PROBLEM(problem.source, problem.reason)}
					</p>
				))}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
					<Field label={m.LICENSE_REVOCATIONS_FIELD_SOURCE}>{m.LICENSE_REVOCATIONS_SOURCE_LABEL(inForce?.source ?? "none")}</Field>
					<Field label={m.LICENSE_REVOCATIONS_FIELD_COUNT}>{m.LICENSE_REVOCATIONS_COUNT_VALUE(inForce?.count ?? 0, status?.builtIn ?? 0)}</Field>
					{inForce ? (
						<>
							<Field label={m.LICENSE_REVOCATIONS_FIELD_ISSUED}>{new Date(inForce.issuedAt).toLocaleString()}</Field>
							<Field label={m.LICENSE_REVOCATIONS_FIELD_SEQUENCE}>
								<span className="font-mono text-xs">{inForce.sequence}</span>
							</Field>
						</>
					) : null}
					<Field label={m.LICENSE_REVOCATIONS_FIELD_ONLINE}>
						{status?.online.enabled ? m.LICENSE_REVOCATIONS_ONLINE_ON(status.online.lastCheckedAt) : m.LICENSE_REVOCATIONS_ONLINE_OFF}
					</Field>
				</dl>
				<div className="flex flex-col gap-2">
					<Label htmlFor="license-revocation-list" className="sr-only">
						{m.LICENSE_REVOCATIONS_TITLE}
					</Label>
					<Textarea
						id="license-revocation-list"
						value={list}
						onChange={(event) => setList(event.target.value)}
						placeholder={m.LICENSE_REVOCATIONS_UPLOAD_PLACEHOLDER}
						rows={3}
						spellCheck={false}
						autoComplete="off"
						disabled={disabled}
						className="font-mono text-xs"
					/>
					<input ref={fileInput} type="file" accept=".s360r,text/plain" className="hidden" onChange={handleFile} disabled={disabled} />
				</div>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<Button type="button" variant="outline" onClick={() => fileInput.current?.click()} disabled={disabled}>
						<FileUp className="mr-2 h-4 w-4" />
						{m.LICENSE_REVOCATIONS_UPLOAD_FILE}
					</Button>
					<Button type="button" onClick={handleUpload} disabled={disabled || !list.trim()}>
						{isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
						{m.LICENSE_REVOCATIONS_UPLOAD_SUBMIT}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
}
