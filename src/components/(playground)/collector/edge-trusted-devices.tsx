"use client";

// SHIELD: trusted device keys — Security → WAF → Edge instances → Trusted
// devices. The current environment's devices, by the app's pseudonymous user
// id: search, filter to one user, revoke one device or all of a user's (with a
// confirm), and drill from a device to the Edge requests it signed
// (spans carrying shield360.edge.device.id). Revoking is presentation-gated
// by canManage; the routes enforce collector.manage themselves.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, Loader2, RefreshCw, Smartphone, X } from "lucide-react";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import type { ConsoleDeviceRow } from "@/lib/platform/edge/device-registry";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const DOCS_URL = "https://docs.shield360.ai/latest/shield360/trusted-devices";
const MUTED = "text-sm text-stone-500 dark:text-stone-400";
const CELL = "px-3 py-2 align-top";

type ListResponse = { devices: ConsoleDeviceRow[]; truncated: boolean; canManage: boolean };
type Pending = { kind: "one"; device: ConsoleDeviceRow } | { kind: "user"; userRef: string };

/** The trace explorer narrowed to the Edge requests one device signed. */
export function deviceRequestsHref(kid: string): string {
	const q = new URLSearchParams();
	q.append("cf", ["SpanAttributes", "shield360.edge.device.id", kid].join("|"));
	return `/security/traces?${q.toString()}`;
}

export default function EdgeTrustedDevices({ reloadKey, disabled }: { reloadKey: string; disabled: boolean }) {
	const m = getMessage();
	const [query, setQuery] = useState("");
	const [debounced, setDebounced] = useState("");
	const [userRef, setUserRef] = useState<string | null>(null);
	const [showAll, setShowAll] = useState(false);
	const [pending, setPending] = useState<Pending | null>(null);
	const { data, error, isLoading, fireRequest } = useFetchWrapper<ListResponse>();
	const { fireRequest: revoke, isLoading: revoking } = useFetchWrapper<{ revoked: boolean | number }>();

	useEffect(() => {
		const id = window.setTimeout(() => setDebounced(query.trim()), 250);
		return () => window.clearTimeout(id);
	}, [query]);

	const load = useCallback(() => {
		const q = new URLSearchParams();
		if (debounced) q.set("q", debounced);
		if (userRef) q.set("userRef", userRef);
		if (showAll) q.set("all", "1");
		const rest = q.toString();
		return fireRequest({ requestType: "GET", url: `/api/edge/trusted-devices${rest ? `?${rest}` : ""}` });
	}, [fireRequest, debounced, userRef, showAll]);

	useEffect(() => {
		if (!disabled) load();
	}, [load, reloadKey, disabled]);

	const confirm = () => {
		const target = pending;
		setPending(null);
		if (!target) return;
		const url =
			target.kind === "one"
				? `/api/edge/trusted-devices/${encodeURIComponent(target.device.kid)}`
				: `/api/edge/trusted-devices?${new URLSearchParams({ userRef: target.userRef }).toString()}`;
		revoke({
			requestType: "DELETE",
			url,
			successCb: (res?: { revoked: boolean | number }) => {
				toast.success(target.kind === "one" ? m.TRUSTED_DEVICES_REVOKED : m.TRUSTED_DEVICES_REVOKED_USER(Number(res?.revoked) || 0));
				load();
			},
			failureCb: (err?: string) => toast.error(err || m.TRUSTED_DEVICES_REVOKE_FAILED),
		});
	};

	const devices = data?.devices ?? [];
	const canManage = data?.canManage === true;
	const filtered = Boolean(debounced || userRef);

	return (
		<Card className="w-full">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Smartphone className="size-4" />
					{m.TRUSTED_DEVICES_TITLE}
				</CardTitle>
				<p className={MUTED}>
					{m.TRUSTED_DEVICES_DESCRIPTION}{" "}
					<a href={DOCS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
						{m.TRUSTED_DEVICES_DOCS}
						<ExternalLink className="size-3" />
					</a>
				</p>
			</CardHeader>
			<CardContent className="space-y-4">
				{disabled ? (
					<p className={MUTED}>{m.EDGE_DISABLED_NOTICE}</p>
				) : (
					<>
						<div className="flex flex-wrap items-center gap-3">
							<Input
								aria-label={m.TRUSTED_DEVICES_SEARCH}
								placeholder={m.TRUSTED_DEVICES_SEARCH}
								value={query}
								maxLength={128}
								onChange={(e) => setQuery(e.target.value)}
								className="max-w-xs"
							/>
							<label className="flex items-center gap-2 text-sm">
								<input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
								{m.TRUSTED_DEVICES_SHOW_ALL}
							</label>
							{userRef && (
								<span className="inline-flex items-center gap-2 rounded-md bg-stone-100 px-2 py-1 text-sm dark:bg-stone-800">
									{m.TRUSTED_DEVICES_SHOWING_USER(userRef)}
									<button type="button" onClick={() => setUserRef(null)} aria-label={m.TRUSTED_DEVICES_CLEAR_USER} title={m.TRUSTED_DEVICES_CLEAR_USER}>
										<X className="size-3.5" />
									</button>
								</span>
							)}
							{userRef && canManage && (
								<Button size="sm" variant="outline" disabled={revoking} onClick={() => setPending({ kind: "user", userRef })}>
									{m.TRUSTED_DEVICES_REVOKE_USER}
								</Button>
							)}
						</div>
						{data && !canManage && <p className={MUTED}>{m.TRUSTED_DEVICES_READ_ONLY}</p>}
						{isLoading && !data ? (
							<div className="flex items-center gap-2 text-sm" role="status" aria-label={m.TRUSTED_DEVICES_LOADING}>
								<Loader2 className="size-4 animate-spin" />
							</div>
						) : error && !data ? (
							<div className="flex flex-wrap items-center gap-3" role="alert">
								<p className="text-sm text-red-600 dark:text-red-400">{m.TRUSTED_DEVICES_LOAD_FAILED}</p>
								<Button size="sm" variant="outline" onClick={() => load()}>
									<RefreshCw className="mr-1.5 size-3.5" />
									{m.TRUSTED_DEVICES_RETRY}
								</Button>
							</div>
						) : devices.length === 0 ? (
							<p className={MUTED}>{filtered ? m.TRUSTED_DEVICES_NO_MATCH : m.TRUSTED_DEVICES_EMPTY}</p>
						) : (
							<div className="overflow-x-auto">
								<table className="w-full text-sm">
									<thead className="text-left text-xs uppercase text-stone-500 dark:text-stone-400">
										<tr>
											<th className={CELL}>{m.TRUSTED_DEVICES_COLUMNS.user}</th>
											<th className={CELL}>{m.TRUSTED_DEVICES_COLUMNS.label}</th>
											<th className={CELL}>{m.TRUSTED_DEVICES_COLUMNS.trust}</th>
											<th className={CELL}>{m.TRUSTED_DEVICES_COLUMNS.scope}</th>
											<th className={CELL}>{m.TRUSTED_DEVICES_COLUMNS.lastSeen}</th>
											<th className={CELL}>{m.TRUSTED_DEVICES_COLUMNS.created}</th>
											<th className={CELL}>{m.TRUSTED_DEVICES_COLUMNS.expires}</th>
											<th className={CELL}>{m.TRUSTED_DEVICES_COLUMNS.status}</th>
											<th className={CELL}>{m.TRUSTED_DEVICES_COLUMNS.actions}</th>
										</tr>
									</thead>
									<tbody>
										{devices.map((d) => (
											<tr key={d.kid} className="border-t border-stone-200 dark:border-stone-800" data-testid="trusted-device-row">
												<td className={CELL}>
													<button type="button" className="font-mono underline-offset-2 hover:underline" title={m.TRUSTED_DEVICES_FILTER_USER(d.userRef)} onClick={() => setUserRef(d.userRef)}>
														{d.userRef}
													</button>
												</td>
												<td className={CELL}>
													<Link href={deviceRequestsHref(d.kid)} title={m.TRUSTED_DEVICES_REQUESTS_HINT(d.label)} className="underline-offset-2 hover:underline">
														{d.label || m.TRUSTED_DEVICES_NO_LABEL}
													</Link>
													<div className="font-mono text-xs text-stone-500">{d.kid}</div>
												</td>
												<td className={CELL}>{m.TRUSTED_DEVICES_TRUST[d.trust] ?? d.trust}</td>
												<td className={CELL}>{m.TRUSTED_DEVICES_SCOPE(d.scope.app, d.scope.routes, d.scope.paths)}</td>
												<td className={CELL}>{d.lastSeenAt ? formatDateTime(d.lastSeenAt) : m.TRUSTED_DEVICES_NEVER}</td>
												<td className={CELL}>{formatDateTime(d.createdAt)}</td>
												<td className={CELL}>{d.expiresAt ? formatDateTime(d.expiresAt) : m.TRUSTED_DEVICES_NEVER}</td>
												<td className={CELL}>{m.TRUSTED_DEVICES_STATUS[d.status] ?? d.status}</td>
												<td className={`${CELL} whitespace-nowrap`}>
													<Link href={deviceRequestsHref(d.kid)} className="mr-2 text-sm underline-offset-2 hover:underline" title={m.TRUSTED_DEVICES_REQUESTS_HINT(d.label)}>
														{m.TRUSTED_DEVICES_REQUESTS}
													</Link>
													{canManage && d.status === "active" && (
														<>
															<Button size="sm" variant="outline" disabled={revoking} onClick={() => setPending({ kind: "one", device: d })}>
																{m.TRUSTED_DEVICES_REVOKE}
															</Button>
															<Button size="sm" variant="ghost" className="ml-1" disabled={revoking} title={m.TRUSTED_DEVICES_REVOKE_USER_HINT(d.userRef)} onClick={() => setPending({ kind: "user", userRef: d.userRef })}>
																{m.TRUSTED_DEVICES_REVOKE_USER}
															</Button>
														</>
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
								{data?.truncated && <p className={`${MUTED} mt-2`}>{m.TRUSTED_DEVICES_TRUNCATED(devices.length)}</p>}
							</div>
						)}
					</>
				)}
			</CardContent>
			<AlertDialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{pending?.kind === "user" ? m.TRUSTED_DEVICES_REVOKE_USER : m.TRUSTED_DEVICES_REVOKE}</AlertDialogTitle>
						<AlertDialogDescription>
							{pending?.kind === "one" ? m.TRUSTED_DEVICES_REVOKE_CONFIRM(pending.device.label, pending.device.userRef) : pending ? m.TRUSTED_DEVICES_REVOKE_USER_CONFIRM(pending.userRef) : ""}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.TRUSTED_DEVICES_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={confirm}>{m.TRUSTED_DEVICES_CONFIRM}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Card>
	);
}
