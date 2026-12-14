"use client";

import { useState } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";

type Result = {
	valid: boolean;
	signature: "valid" | "invalid" | "unsigned" | "unknown_key" | "missing";
	record: "known" | "unknown" | "mismatch";
	packageId: string;
	keyId: string | null;
	manifestSha256: string;
	framework: string;
	period: { from: string; to: string };
	generatedAt: string | null;
};

/** A signature file's bytes as base64; signature.json is passed through as text. */
async function signatureFrom(file: File): Promise<string> {
	if (file.name.endsWith(".json")) return file.text();
	const bytes = new Uint8Array(await file.arrayBuffer());
	let binary = "";
	bytes.forEach((b) => (binary += String.fromCharCode(b)));
	return btoa(binary);
}

export default function VerifyEvidence() {
	const m = getMessage();
	const [manifest, setManifest] = useState("");
	const [signature, setSignature] = useState("");
	const [state, setState] = useState<"idle" | "checking" | "done" | "failed">("idle");
	const [error, setError] = useState("");
	const [result, setResult] = useState<Result | null>(null);

	const check = async () => {
		setState("checking");
		setError("");
		setResult(null);
		try {
			const response = await fetch("/api/evidence/verify", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ manifest, signature: signature.trim() || null }),
			});
			const body = (await response.json().catch(() => null)) as { data?: Result; err?: string } | null;
			if (!response.ok || !body?.data) {
				setError(body?.err || m.EVIDENCE_VERIFY_FAILED);
				setState("failed");
				return;
			}
			setResult(body.data);
			setState("done");
		} catch {
			setError(m.EVIDENCE_VERIFY_FAILED);
			setState("failed");
		}
	};

	return (
		<main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-4 px-4 py-10">
			<h1 className="text-2xl font-semibold">{m.EVIDENCE_VERIFY_TITLE}</h1>
			<p className="text-sm text-stone-600 dark:text-stone-400">{m.EVIDENCE_VERIFY_DESCRIPTION}</p>

			<div className="flex flex-col gap-2">
				<Label htmlFor="evidence-manifest-file">{m.EVIDENCE_VERIFY_MANIFEST}</Label>
				<input
					id="evidence-manifest-file"
					type="file"
					accept="application/json,.json"
					className="text-sm"
					onChange={async (e) => {
						const file = e.target.files?.[0];
						if (file) setManifest(await file.text());
					}}
				/>
				<Textarea
					aria-label={m.EVIDENCE_VERIFY_MANIFEST}
					value={manifest}
					onChange={(e) => setManifest(e.target.value)}
					rows={8}
					className="font-mono text-xs"
					placeholder={m.EVIDENCE_VERIFY_MANIFEST_PLACEHOLDER}
				/>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.EVIDENCE_VERIFY_EXACT_BYTES}</p>
			</div>

			<div className="flex flex-col gap-2">
				<Label htmlFor="evidence-signature-file">{m.EVIDENCE_VERIFY_SIGNATURE}</Label>
				<input
					id="evidence-signature-file"
					type="file"
					accept=".sig,.json,application/octet-stream,application/json"
					className="text-sm"
					onChange={async (e) => {
						const file = e.target.files?.[0];
						if (file) setSignature(await signatureFrom(file));
					}}
				/>
				<Textarea
					aria-label={m.EVIDENCE_VERIFY_SIGNATURE}
					value={signature}
					onChange={(e) => setSignature(e.target.value)}
					rows={2}
					className="font-mono text-xs"
					placeholder={m.EVIDENCE_VERIFY_SIGNATURE_PLACEHOLDER}
				/>
			</div>

			<div>
				<Button onClick={check} disabled={!manifest.trim() || state === "checking"}>
					{state === "checking" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
					{state === "checking" ? m.EVIDENCE_VERIFY_CHECKING : m.EVIDENCE_VERIFY_CHECK}
				</Button>
			</div>

			{state === "failed" ? (
				<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
					{error}
				</p>
			) : null}

			{result ? (
				<section
					role="status"
					className={`flex flex-col gap-2 rounded-lg border p-4 text-sm ${
						result.valid
							? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200"
							: "border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200"
					}`}
				>
					<p className="flex items-center gap-2 font-semibold">
						{result.valid ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <XCircle className="h-4 w-4" aria-hidden="true" />}
						{result.valid ? m.EVIDENCE_VERIFY_VALID : m.EVIDENCE_VERIFY_INVALID}
					</p>
					<p>{m.EVIDENCE_VERIFY_SIGNATURE_RESULT[result.signature](result.keyId || "")}</p>
					<p>{m.EVIDENCE_VERIFY_RECORD_RESULT[result.record]}</p>
					<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
						<dt>{m.EVIDENCE_REPORT_PACKAGE}</dt>
						<dd className="break-all font-mono">{result.packageId}</dd>
						<dt>{m.EVIDENCE_REPORT_FRAMEWORK}</dt>
						<dd>{m.CONTROLS_FRAMEWORK_LABELS[result.framework] || result.framework}</dd>
						<dt>{m.EVIDENCE_VERIFY_PERIOD}</dt>
						<dd>{m.EVIDENCE_PERIOD(result.period.from, result.period.to)}</dd>
						<dt>{m.EVIDENCE_VERIFY_MANIFEST_HASH}</dt>
						<dd className="break-all font-mono">{result.manifestSha256}</dd>
					</dl>
					<p className="text-xs">{m.EVIDENCE_VERIFY_FILES_OFFLINE}</p>
				</section>
			) : null}
		</main>
	);
}
