/*
 * Shield360 hosted multi-tenant proxy.
 * Licensed under the Elastic License 2.0; see tools/oss/licenses or LICENSING.md.
 * Copyright ThinkFleet. Source-available, not Apache-2.0.
 */
"use client";

/**
 * SHIELD: the "Hosted by Shield360" tab of the AI proxy panel, shown only
 * where this deployment runs Shield360's hosted proxy (GET
 * /api/collector/proxies returns `hostedProxy`). It lists the current
 * environment's proxy keys, makes one (the key is shown once, held in this
 * component's memory only, and filled into the base URLs until the page is
 * left) and revokes them. Apps then point their base URL at
 * <hosted url>/t/<key>/<provider> and keep their own provider key.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Cloud, KeyRound, Loader2, RotateCw, Trash2 } from "lucide-react";
import copy from "copy-to-clipboard";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyBlock, Notice } from "@/components/(playground)/collector/extension-policy";
import ProxyMdm from "@/components/(playground)/collector/proxy-mdm";
import getMessage from "@/constants/messages";
import {
	hostedAppSnippets,
	hostedKeyStatus,
	type HostedProxyKeyRow,
	type HostedProxyKeyStatus,
} from "@/lib/platform/collector/proxy-setup";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { formatDateTime } from "@/utils/date";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SECTION_TITLE = "text-xs font-semibold text-stone-800 dark:text-stone-200";
const SELECT_CLASS =
	"h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-800 disabled:cursor-not-allowed disabled:opacity-50 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-200";
const TOAST_ID = "hosted-proxy-key";

const STATUS_VARIANT: Record<HostedProxyKeyStatus, "secondary" | "outline" | "destructive"> = {
	active: "secondary",
	expired: "outline",
	revoked: "destructive",
};

type KeyList = { keys: HostedProxyKeyRow[] };

function when(value: string | null, fallback: string) {
	return value ? formatDateTime(value, undefined, fallback) : fallback;
}

export default function HostedProxySetup({ url, region }: { url: string; region: string | null }) {
	const m = getMessage();
	const { data, error, isLoading, fireRequest } = useFetchWrapper<KeyList>();
	const { fireRequest: create } = useFetchWrapper<{ proxyKey: string }>();
	const { fireRequest: revoke } = useFetchWrapper();
	const [name, setName] = useState("");
	const [expiry, setExpiry] = useState("");
	const [creating, setCreating] = useState(false);
	// Shown once: kept in memory for this page only, never stored.
	const [fresh, setFresh] = useState<string | null>(null);

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/collector/proxy-keys" });
	}, [fireRequest]);

	useEffect(() => {
		load();
	}, [load]);

	const snippets = useMemo(() => hostedAppSnippets(url, fresh), [url, fresh]);
	const statusLabels: Record<HostedProxyKeyStatus, string> = {
		active: m.HOSTED_PROXY_STATUS_ACTIVE,
		expired: m.HOSTED_PROXY_STATUS_EXPIRED,
		revoked: m.HOSTED_PROXY_STATUS_REVOKED,
	};

	const handleCreate = (event: React.FormEvent) => {
		event.preventDefault();
		const trimmed = name.trim();
		if (!trimmed || creating) return;
		setCreating(true);
		toast.loading(m.SAVING, { id: TOAST_ID });
		create({
			requestType: "POST",
			url: "/api/collector/proxy-keys",
			body: JSON.stringify({ name: trimmed, expiresInDays: expiry ? Number(expiry) : null }),
			successCb: (res?: { proxyKey?: string }) => {
				setCreating(false);
				if (res?.proxyKey) setFresh(res.proxyKey);
				setName("");
				toast.success(m.HOSTED_PROXY_CREATED, { id: TOAST_ID });
				load();
			},
			failureCb: (err?: string) => {
				setCreating(false);
				toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID });
			},
		});
	};

	const handleRevoke = (row: HostedProxyKeyRow) => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		revoke({
			requestType: "DELETE",
			url: `/api/collector/proxy-keys/${encodeURIComponent(row.id)}`,
			successCb: () => {
				// The key on screen may be the one just revoked.
				setFresh(null);
				toast.success(m.HOSTED_PROXY_REVOKED, { id: TOAST_ID });
				load();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	let list: React.ReactNode;
	if (isLoading && !data) {
		list = (
			<p className={`flex items-center gap-2 ${MUTED}`}>
				<Loader2 className="size-3.5 animate-spin" />
				{m.HOSTED_PROXY_KEYS_LOADING}
			</p>
		);
	} else if (error && !data) {
		list = (
			<Notice tone="amber">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span>{m.HOSTED_PROXY_KEYS_ERROR}</span>
					<Button type="button" size="xs" variant="outline" onClick={load}>
						<RotateCw className="mr-1 size-3" />
						{m.PROXY_SETUP_RETRY}
					</Button>
				</div>
			</Notice>
		);
	} else if (!data || data.keys.length === 0) {
		list = <p className={MUTED}>{m.HOSTED_PROXY_KEYS_EMPTY}</p>;
	} else {
		list = (
			<div className="overflow-x-auto">
				<table className="w-full text-left text-xs">
					<thead className="text-stone-500 dark:text-stone-400">
						<tr>
							<th className="py-1 pr-3 font-medium">{m.HOSTED_PROXY_COL_NAME}</th>
							<th className="py-1 pr-3 font-medium">{m.HOSTED_PROXY_COL_KEY}</th>
							<th className="py-1 pr-3 font-medium">{m.HOSTED_PROXY_COL_CREATED}</th>
							<th className="py-1 pr-3 font-medium">{m.HOSTED_PROXY_COL_LAST_USED}</th>
							<th className="py-1 pr-3 font-medium">{m.HOSTED_PROXY_COL_EXPIRES}</th>
							<th className="py-1 pr-3 font-medium">{m.HOSTED_PROXY_COL_STATUS}</th>
							<th className="py-1 font-medium" />
						</tr>
					</thead>
					<tbody className="text-stone-800 dark:text-stone-200">
						{data.keys.map((row) => {
							const status = hostedKeyStatus(row);
							return (
								<tr key={row.id} className="border-t border-stone-100 align-top dark:border-stone-800">
									<td className="py-1.5 pr-3 font-medium">{row.name}</td>
									<td className="py-1.5 pr-3 font-mono">{row.prefix}</td>
									<td className="py-1.5 pr-3">{when(row.createdAt, m.PROXY_SETUP_NONE)}</td>
									<td className="py-1.5 pr-3">{when(row.lastUsedAt, m.PROXY_SETUP_NEVER)}</td>
									<td className="py-1.5 pr-3">{when(row.expiresAt, m.HOSTED_PROXY_NEVER_EXPIRES)}</td>
									<td className="py-1.5 pr-3">
										<Badge variant={STATUS_VARIANT[status]}>{statusLabels[status]}</Badge>
									</td>
									<td className="py-1.5 text-right">
										{status === "active" && (
											<Button size="xs" variant="ghost" onClick={() => handleRevoke(row)} aria-label={`${m.HOSTED_PROXY_REVOKE} ${row.name}`}>
												<Trash2 className="mr-1 size-3" />
												{m.HOSTED_PROXY_REVOKE}
											</Button>
										)}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		);
	}

	return (
		<div className="space-y-4">
			<p className={`flex items-start gap-2 ${MUTED}`}>
				<Cloud className="mt-0.5 size-3.5 shrink-0" />
				{m.HOSTED_PROXY_INTRO}
			</p>
			<Notice tone="stone">{m.HOSTED_PROXY_DATA_FLOW(region)}</Notice>

			<section className="space-y-2">
				<div className="flex items-center justify-between gap-2">
					<p className={SECTION_TITLE}>{m.HOSTED_PROXY_KEYS_TITLE}</p>
					{data && (
						<Button type="button" size="xs" variant="ghost" onClick={load} aria-label={m.PROXY_SETUP_RETRY}>
							<RotateCw className="size-3" />
						</Button>
					)}
				</div>
				{list}
				<form onSubmit={handleCreate} className="flex flex-wrap items-end gap-2">
					<label className="flex min-w-48 flex-1 flex-col gap-1">
						<span className={MUTED}>{m.HOSTED_PROXY_NAME_LABEL}</span>
						<Input
							value={name}
							maxLength={128}
							onChange={(e) => setName(e.target.value)}
							placeholder={m.HOSTED_PROXY_NAME_PLACEHOLDER}
							className="h-8 text-xs"
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span className={MUTED}>{m.HOSTED_PROXY_EXPIRY_LABEL}</span>
						<select className={SELECT_CLASS} value={expiry} onChange={(e) => setExpiry(e.target.value)}>
							{m.HOSTED_PROXY_EXPIRY_OPTIONS.map((option) => (
								<option key={option.value} value={option.value}>
									{option.label}
								</option>
							))}
						</select>
					</label>
					<Button type="submit" size="sm" disabled={!name.trim() || creating}>
						{creating ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <KeyRound className="mr-1.5 size-3.5" />}
						{creating ? m.HOSTED_PROXY_CREATING : m.HOSTED_PROXY_CREATE}
					</Button>
				</form>
				{fresh && (
					<div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-800 dark:bg-emerald-950/30">
						<p className="mb-2 text-xs text-emerald-700 dark:text-emerald-300">{m.HOSTED_PROXY_KEY_ONCE}</p>
						<div className="flex items-center gap-2">
							<code
								data-testid="hosted-proxy-key"
								className="flex-1 overflow-x-auto whitespace-nowrap rounded-sm bg-white px-2 py-1.5 font-mono text-xs text-stone-800 dark:bg-stone-900 dark:text-stone-200"
							>
								{fresh}
							</code>
							<Button
								type="button"
								size="xs"
								variant="ghost"
								onClick={() => {
									copy(fresh);
									toast.success(m.COPIED_TO_CLIPBOARD);
								}}
							>
								{m.HOSTED_PROXY_KEY_COPY}
							</Button>
						</div>
					</div>
				)}
			</section>

			<section className="space-y-2">
				<p className={SECTION_TITLE}>{m.HOSTED_PROXY_APPS_TITLE}</p>
				<p className={MUTED}>{fresh ? m.HOSTED_PROXY_APPS_HINT : `${m.HOSTED_PROXY_APPS_HINT} ${m.HOSTED_PROXY_KEY_PLACEHOLDER_HINT}`}</p>
				<Tabs defaultValue="openai">
					<TabsList className="h-auto flex-wrap justify-start">
						{snippets.map((s) => (
							<TabsTrigger key={s.id} value={s.id}>
								{m.PROXY_SETUP_APP_LABELS[s.id]}
							</TabsTrigger>
						))}
					</TabsList>
					{snippets.map((s) => (
						<TabsContent key={s.id} value={s.id} className="space-y-2">
							{s.id === "litellm" ? (
								<CopyBlock label={m.PROXY_SETUP_APPS_CONFIG} text={s.code} />
							) : (
								<>
									<CopyBlock label={m.PROXY_SETUP_APPS_BASE_URL} text={s.baseUrl} />
									<CopyBlock label={m.PROXY_SETUP_APPS_ENV} text={s.env} />
									<CopyBlock label={m.PROXY_SETUP_APPS_CODE} text={s.code} />
								</>
							)}
						</TabsContent>
					))}
				</Tabs>
			</section>

			{/* SHIELD: proxy MDM — the key just created fills into the files. */}
			<ProxyMdm hostedUrl={url} proxyKey={fresh} />
		</div>
	);
}
