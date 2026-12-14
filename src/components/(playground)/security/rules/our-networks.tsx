"use client";

/**
 * SHIELD: our networks — the organization's own named networks (Office, Home,
 * AWS NAT, Monitoring), edited in Security → Rules → Protection settings. The
 * live connection map marks client networks that hold one as "ours", keeps
 * them out of "others" and offers an Ours / Others / All filter. "Add my
 * current IP" adds the address the server saw this request come from (the
 * trusted proxy hops only). Changing the list needs collector.manage; the
 * server checks it, the buttons only follow it.
 */

import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { NETWORKS_API, normalizeCidr, type OurNetwork } from "@/lib/security/networks/shared";
import { getRequestHeaders } from "@/utils/api";

type Loaded = { networks: OurNetwork[]; you: { address: string | null; cidr: string | null }; can: { manage: boolean } };
type State = { status: "loading" | "ready" | "error"; data: Loaded | null; error: string | null };

export default function OurNetworks() {
	const m = getMessage();
	const [state, setState] = useState<State>({ status: "loading", data: null, error: null });
	const [name, setName] = useState("");
	const [cidr, setCidr] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);

	const load = useCallback(async () => {
		setState((s) => ({ status: "loading", data: s.data, error: null }));
		try {
			const r = await fetch(NETWORKS_API, { headers: getRequestHeaders(), cache: "no-store" });
			const body = (await r.json().catch(() => ({}))) as { data?: Loaded; err?: string };
			if (!r.ok || !body.data || !Array.isArray(body.data.networks)) setState({ status: "error", data: null, error: body.err ?? m.OURNET_LOAD_FAILED });
			else setState({ status: "ready", data: body.data, error: null });
		} catch {
			setState({ status: "error", data: null, error: m.OURNET_LOAD_FAILED });
		}
	}, [m]);
	useEffect(() => {
		void load();
	}, [load]);

	const add = async (entry: { name: string; cidr: string }) => {
		setProblem(null);
		if (!entry.name.trim()) return setProblem(m.OURNET_NAME_REQUIRED);
		if (!normalizeCidr(entry.cidr)) return setProblem(m.OURNET_CIDR_INVALID);
		setBusy("add");
		try {
			const r = await fetch(NETWORKS_API, { method: "POST", headers: { ...getRequestHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(entry) });
			const body = (await r.json().catch(() => ({}))) as { err?: string };
			if (!r.ok) setProblem(body.err ?? m.OURNET_SAVE_FAILED);
			else {
				setName("");
				setCidr("");
				await load();
			}
		} catch {
			setProblem(m.OURNET_SAVE_FAILED);
		} finally {
			setBusy(null);
		}
	};
	const remove = async (id: string) => {
		setProblem(null);
		setBusy(id);
		try {
			const r = await fetch(`${NETWORKS_API}?${new URLSearchParams({ id }).toString()}`, { method: "DELETE", headers: getRequestHeaders() });
			const body = (await r.json().catch(() => ({}))) as { err?: string };
			if (!r.ok) setProblem(body.err ?? m.OURNET_SAVE_FAILED);
			else await load();
		} catch {
			setProblem(m.OURNET_SAVE_FAILED);
		} finally {
			setBusy(null);
		}
	};

	if (state.status === "loading" && !state.data) return <p className="text-sm text-tertiary">{m.OURNET_LOADING}</p>;
	if (state.status === "error" && !state.data)
		return (
			<div role="alert" className="flex flex-col items-start gap-2">
				<p className="text-sm text-error-primary">{state.error}</p>
				<Button size="sm" color="secondary" onPress={() => void load()}>
					{m.OURNET_RETRY}
				</Button>
			</div>
		);
	const data = state.data!;
	const canManage = data.can.manage;
	const mine = data.you.cidr;
	const alreadyMine = !!mine && data.networks.some((n) => n.cidr === mine);

	return (
		<div className="flex flex-col gap-3">
			{!canManage ? <p className="text-sm text-tertiary">{m.OURNET_READ_ONLY}</p> : null}
			{data.networks.length ? (
				<table className="w-full text-sm" aria-label={m.OURNET_SECTION}>
					<thead>
						<tr className="text-left text-xs text-tertiary">
							<th className="py-1 font-medium">{m.OURNET_COL_NAME}</th>
							<th className="py-1 font-medium">{m.OURNET_COL_CIDR}</th>
							<th className="py-1" />
						</tr>
					</thead>
					<tbody>
						{data.networks.map((n) => (
							<tr key={n.id} className="border-t border-secondary">
								<td className="py-1.5">{n.name}</td>
								<td className="py-1.5 font-mono text-xs">{n.cidr}</td>
								<td className="py-1.5 text-right">
									<Button size="xs" color="secondary" iconLeading={Trash2} isDisabled={!canManage || !!busy} isLoading={busy === n.id} onPress={() => void remove(n.id)} aria-label={m.OURNET_REMOVE(n.name)}>
										{m.OURNET_REMOVE_SHORT}
									</Button>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<p className="text-sm text-tertiary">{m.OURNET_EMPTY}</p>
			)}
			<form
				className="flex flex-wrap items-end gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					void add({ name, cidr });
				}}
			>
				<label className="flex flex-col gap-0.5 text-xs text-tertiary">
					<span>{m.OURNET_COL_NAME}</span>
					<input value={name} maxLength={64} disabled={!canManage} onChange={(e) => setName(e.target.value)} placeholder={m.OURNET_NAME_PLACEHOLDER} className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-sm text-text-primary disabled:opacity-50" />
				</label>
				<label className="flex flex-col gap-0.5 text-xs text-tertiary">
					<span>{m.OURNET_COL_CIDR}</span>
					<input value={cidr} maxLength={49} disabled={!canManage} onChange={(e) => setCidr(e.target.value)} placeholder={m.OURNET_CIDR_PLACEHOLDER} className="rounded-md border border-primary bg-bg-primary px-2 py-1 font-mono text-sm text-text-primary disabled:opacity-50" />
				</label>
				<Button size="sm" color="primary" type="submit" iconLeading={Plus} isDisabled={!canManage || !!busy} isLoading={busy === "add"}>
					{m.OURNET_ADD}
				</Button>
				<Button
					size="sm"
					color="secondary"
					isDisabled={!canManage || !!busy || !mine || alreadyMine}
					onPress={() => mine && void add({ name: name.trim() || m.OURNET_MY_IP_NAME, cidr: mine })}
				>
					{m.OURNET_ADD_MINE}
				</Button>
			</form>
			<p className="text-xs text-tertiary">{mine ? (alreadyMine ? m.OURNET_MINE_LISTED(mine) : m.OURNET_MINE(mine)) : m.OURNET_MINE_UNKNOWN}</p>
			{problem ? (
				<p role="alert" className="text-sm text-error-primary">
					{problem}
				</p>
			) : null}
		</div>
	);
}
