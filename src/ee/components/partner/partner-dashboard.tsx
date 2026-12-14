"use client";

import { useCallback, useEffect, useState } from "react";
import {
	Building2,
	Users,
	Plus,
	Pause,
	Play,
	ArrowRight,
	Loader2,
} from "lucide-react";
import * as m from "@/ee/constants/messages/en";

type PartnerClient = {
	id: string;
	name: string;
	slug: string;
	status: "active" | "suspended";
	memberCount: number;
	projectCount: number;
	createdAt: string;
	suspendedAt: string | null;
};

type PartnerRollup = {
	totalClients: number;
	activeClients: number;
	suspendedClients: number;
	totalMembers: number;
};

function StatCard({
	label,
	value,
	icon,
}: {
	label: string;
	value: number;
	icon: React.ReactNode;
}) {
	return (
		<div className="flex items-center gap-3 rounded-lg border border-stone-200 bg-white px-4 py-3 dark:border-stone-800 dark:bg-stone-900">
			<div className="flex h-9 w-9 items-center justify-center rounded-md bg-stone-100 text-stone-500 dark:bg-stone-800 dark:text-stone-400">
				{icon}
			</div>
			<div>
				<p className="text-2xl font-semibold tabular-nums">{value}</p>
				<p className="text-xs text-stone-500 dark:text-stone-400">{label}</p>
			</div>
		</div>
	);
}

function ProvisionDialog({
	open,
	onClose,
	onProvision,
}: {
	open: boolean;
	onClose: () => void;
	onProvision: (name: string) => Promise<void>;
}) {
	const [name, setName] = useState("");
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (!open) return null;

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setLoading(true);
		setError(null);
		try {
			await onProvision(name.trim());
			setName("");
			onClose();
		} catch (err: any) {
			setError(err?.message || m.PARTNER_PROVISION_ERROR);
		} finally {
			setLoading(false);
		}
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
			<div className="w-full max-w-md rounded-lg border border-stone-200 bg-white p-6 shadow-lg dark:border-stone-700 dark:bg-stone-900">
				<h2 className="mb-4 text-lg font-semibold">{m.PARTNER_PROVISION_TITLE}</h2>
				<form onSubmit={handleSubmit}>
					<label className="mb-1 block text-sm font-medium text-stone-700 dark:text-stone-300">
						{m.PARTNER_PROVISION_NAME_LABEL}
					</label>
					<input
						type="text"
						value={name}
						onChange={(e) => setName(e.target.value)}
						placeholder={m.PARTNER_PROVISION_NAME_PLACEHOLDER}
						className="mb-4 w-full rounded-md border border-stone-300 px-3 py-2 text-sm dark:border-stone-600 dark:bg-stone-800"
						autoFocus
						required
						maxLength={120}
					/>
					{error && (
						<p className="mb-3 text-sm text-red-600 dark:text-red-400">{error}</p>
					)}
					<div className="flex justify-end gap-2">
						<button
							type="button"
							onClick={onClose}
							className="rounded-md border border-stone-300 px-3 py-1.5 text-sm dark:border-stone-600"
						>
							Cancel
						</button>
						<button
							type="submit"
							disabled={loading || !name.trim()}
							className="flex items-center gap-1 rounded-md bg-stone-900 px-3 py-1.5 text-sm text-white disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900"
						>
							{loading && <Loader2 className="h-3 w-3 animate-spin" />}
							{m.PARTNER_PROVISION_SUBMIT}
						</button>
					</div>
				</form>
			</div>
		</div>
	);
}

export default function PartnerDashboard() {
	const [clients, setClients] = useState<PartnerClient[]>([]);
	const [rollup, setRollup] = useState<PartnerRollup | null>(null);
	const [loading, setLoading] = useState(true);
	const [showProvision, setShowProvision] = useState(false);
	const [actionLoading, setActionLoading] = useState<string | null>(null);

	const fetchData = useCallback(async () => {
		try {
			const [clientsRes, rollupRes] = await Promise.all([
				fetch("/api/partner/clients"),
				fetch("/api/partner/rollup"),
			]);
			if (clientsRes.ok) setClients(await clientsRes.json());
			if (rollupRes.ok) setRollup(await rollupRes.json());
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		fetchData();
	}, [fetchData]);

	const handleProvision = async (name: string) => {
		const res = await fetch("/api/partner/clients", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name }),
		});
		if (!res.ok) {
			const data = await res.json().catch(() => ({}));
			throw new Error(data.err || m.PARTNER_PROVISION_ERROR);
		}
		await fetchData();
	};

	const handleAction = async (clientId: string, action: "suspend" | "reactivate") => {
		setActionLoading(clientId);
		try {
			await fetch(`/api/partner/clients/${clientId}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action }),
			});
			await fetchData();
		} finally {
			setActionLoading(null);
		}
	};

	const handleEnter = async (clientId: string) => {
		const res = await fetch("/api/organisations/current", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ organisationId: clientId }),
		});
		if (res.ok) window.location.href = "/";
	};

	if (loading) {
		return (
			<div className="flex items-center justify-center py-12">
				<Loader2 className="h-6 w-6 animate-spin text-stone-400" />
			</div>
		);
	}

	return (
		<div className="space-y-6">
			{rollup && (
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
					<StatCard
						label={m.PARTNER_ROLLUP_TOTAL_CLIENTS}
						value={rollup.totalClients}
						icon={<Building2 className="h-4 w-4" />}
					/>
					<StatCard
						label={m.PARTNER_ROLLUP_ACTIVE_CLIENTS}
						value={rollup.activeClients}
						icon={<Play className="h-4 w-4" />}
					/>
					<StatCard
						label={m.PARTNER_ROLLUP_SUSPENDED_CLIENTS}
						value={rollup.suspendedClients}
						icon={<Pause className="h-4 w-4" />}
					/>
					<StatCard
						label={m.PARTNER_ROLLUP_TOTAL_MEMBERS}
						value={rollup.totalMembers}
						icon={<Users className="h-4 w-4" />}
					/>
				</div>
			)}

			<div className="flex items-center justify-between">
				<h2 className="text-sm font-semibold">{m.PARTNER_CLIENTS_HEADING}</h2>
				<button
					onClick={() => setShowProvision(true)}
					className="flex items-center gap-1 rounded-md bg-stone-900 px-3 py-1.5 text-sm text-white dark:bg-stone-100 dark:text-stone-900"
				>
					<Plus className="h-3.5 w-3.5" />
					{m.PARTNER_PROVISION_SUBMIT}
				</button>
			</div>

			{clients.length === 0 ? (
				<p className="py-8 text-center text-sm text-stone-500">{m.PARTNER_NO_CLIENTS}</p>
			) : (
				<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
					<table className="w-full text-sm">
						<thead>
							<tr className="border-b border-stone-200 bg-stone-50 text-left text-xs font-medium text-stone-500 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-400">
								<th className="px-4 py-2">{m.PARTNER_CLIENTS_TABLE_NAME}</th>
								<th className="px-4 py-2">{m.PARTNER_CLIENTS_TABLE_STATUS}</th>
								<th className="px-4 py-2 text-right">{m.PARTNER_CLIENTS_TABLE_MEMBERS}</th>
								<th className="px-4 py-2">{m.PARTNER_CLIENTS_TABLE_CREATED}</th>
								<th className="px-4 py-2" />
							</tr>
						</thead>
						<tbody>
							{clients.map((client) => (
								<tr
									key={client.id}
									className="border-b border-stone-100 last:border-0 dark:border-stone-800"
								>
									<td className="px-4 py-2.5 font-medium">{client.name}</td>
									<td className="px-4 py-2.5">
										<span
											className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
												client.status === "active"
													? "bg-green-50 text-green-700 dark:bg-green-900/30 dark:text-green-400"
													: "bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
											}`}
										>
											{client.status === "active" ? "Active" : "Suspended"}
										</span>
									</td>
									<td className="px-4 py-2.5 text-right tabular-nums">
										{client.memberCount}
									</td>
									<td className="px-4 py-2.5 text-stone-500">
										{new Date(client.createdAt).toLocaleDateString()}
									</td>
									<td className="px-4 py-2.5">
										<div className="flex items-center justify-end gap-1">
											{client.status === "active" ? (
												<button
													onClick={() => handleAction(client.id, "suspend")}
													disabled={actionLoading === client.id}
													className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600 dark:hover:bg-stone-800"
													title={m.PARTNER_SUSPEND_ACTION}
												>
													<Pause className="h-3.5 w-3.5" />
												</button>
											) : (
												<button
													onClick={() => handleAction(client.id, "reactivate")}
													disabled={actionLoading === client.id}
													className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600 dark:hover:bg-stone-800"
													title={m.PARTNER_REACTIVATE_ACTION}
												>
													<Play className="h-3.5 w-3.5" />
												</button>
											)}
											<button
												onClick={() => handleEnter(client.id)}
												className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600 dark:hover:bg-stone-800"
												title={m.PARTNER_ENTER_CLIENT}
											>
												<ArrowRight className="h-3.5 w-3.5" />
											</button>
										</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			<ProvisionDialog
				open={showProvision}
				onClose={() => setShowProvision(false)}
				onProvision={handleProvision}
			/>
		</div>
	);
}
