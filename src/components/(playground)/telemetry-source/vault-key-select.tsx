"use client";

// Picking a Vault entry by name for a connector secret. Only names (and, for
// references, which external store holds the value) are listed — never values.

import { useEffect, useState } from "react";
import Link from "next/link";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getRequestHeaders } from "@/utils/api";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

type VaultRow = { key: string; source?: "vault" | "external"; reference?: { store: string } };

const NONE = "__none__";

export default function VaultKeySelect({
	label,
	description,
	value,
	onChange,
}: {
	label: string;
	description?: string;
	value: string;
	onChange: (v: string) => void;
}) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const [rows, setRows] = useState<VaultRow[] | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		fetch("/api/vault/get", {
			method: "POST",
			headers: getRequestHeaders({ "Content-Type": "application/json" }),
			body: "{}",
		})
			.then((res) => (res.ok ? res.json() : Promise.reject()))
			.then((data: unknown) => setRows(Array.isArray(data) ? (data as VaultRow[]) : []))
			.catch(() => {
				setRows([]);
				setFailed(true);
			});
	}, []);

	// Newest first from the API; one entry per name.
	const keys = Array.from(new Map((rows || []).map((r) => [r.key, r])).values());
	// A saved name that is no longer in the vault still shows, so it can be seen and changed.
	const missing = value && rows && !keys.some((r) => r.key === value);

	return (
		<div className="space-y-1.5">
			<Label className="text-xs">{label}</Label>
			<Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)} disabled={rows === null}>
				<SelectTrigger className="bg-white dark:bg-stone-900">
					<SelectValue placeholder={rows === null ? "Loading vault…" : undefined} />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={NONE}>None — enter the secret below</SelectItem>
					{keys.map((r) => (
						<SelectItem key={r.key} value={r.key}>
							{r.key}
							{r.source === "external" && r.reference ? ` (${r.reference.store})` : ""}
						</SelectItem>
					))}
					{missing && (
						<SelectItem value={value}>
							{value} (not in the vault)
						</SelectItem>
					)}
				</SelectContent>
			</Select>
			<p className="text-[11px] leading-4 text-muted-foreground">
				{failed ? "The vault could not be listed. " : rows && keys.length === 0 ? "The vault is empty. " : ""}
				{description}
				{inWorkspace("/vault") ? (
					<>
						{" "}
						<Link href={inWorkspace("/vault")!} className="underline underline-offset-2" target="_blank">
							Open the Vault
						</Link>
					</>
				) : null}
			</p>
		</div>
	);
}
