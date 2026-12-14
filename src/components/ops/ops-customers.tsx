"use client";

// SHIELD: operator console — the customers: tier, whether the relay is
// enrolled and reporting, what is open; admins add a customer and get its
// connection string, shown once.

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import { opsFetch } from "@/components/ops/ops-shared";

export type CustomerRow = {
	id: string;
	name: string;
	status: string;
	tier: string | null;
	selfHosted: boolean;
	enrolled: boolean;
	lastBatchAt: string | null;
	relay: "healthy" | "attention" | "disconnected" | "waiting";
	open: { total: number; critical: number; high: number };
};

const RELAY_TONE: Record<CustomerRow["relay"], string> = {
	healthy: "text-emerald-700 dark:text-emerald-300",
	attention: "text-amber-700 dark:text-amber-400",
	disconnected: "text-red-700 dark:text-red-300",
	waiting: "text-stone-500 dark:text-stone-400",
};

export function ConnectionOnce({ connection, onDone }: { connection: string; onDone: () => void }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs dark:border-amber-900 dark:bg-amber-950/30" data-testid="ops-connection">
			<p className="font-medium">{m.OPS_CONNECTION_ONCE}</p>
			<code className="break-all rounded bg-white p-2 font-mono text-[11px] dark:bg-stone-950">{connection}</code>
			<div className="flex gap-2">
				<Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void navigator.clipboard?.writeText(connection).then(() => toast.success(m.OPS_COPIED, { id: "ops-copy" }))}>
					{m.OPS_COPY}
				</Button>
				<Button size="sm" variant="outline" className="h-7 text-xs" onClick={onDone}>
					{m.OPS_DONE}
				</Button>
			</div>
		</div>
	);
}

export default function OpsCustomers({ customers, admin, onChanged }: { customers: CustomerRow[]; admin: boolean; onChanged: () => Promise<void> }) {
	const m = getMessage();
	const [name, setName] = useState("");
	const [licenseId, setLicenseId] = useState("");
	const [deploymentId, setDeploymentId] = useState("");
	const [busy, setBusy] = useState(false);
	const [connection, setConnection] = useState<string | null>(null);

	const add = async () => {
		setBusy(true);
		const result = await opsFetch<{ connection: string }>("/api/ops/customers", { method: "POST", body: JSON.stringify({ name, licenseId: licenseId || null, deploymentId: deploymentId || null }) });
		setBusy(false);
		if (!result.ok) {
			toast.error(result.message, { id: "ops-customer" });
			return;
		}
		setConnection(result.data.connection);
		setName("");
		setLicenseId("");
		setDeploymentId("");
		await onChanged();
	};

	return (
		<div className="flex flex-col gap-4 p-4" data-testid="ops-customers">
			{admin ? (
				<section className="flex flex-col gap-2">
					<h2 className="text-sm font-semibold">{m.OPS_ADD_CUSTOMER}</h2>
					<p className="max-w-2xl text-xs text-stone-500 dark:text-stone-400">{m.OPS_ADD_CUSTOMER_HINT}</p>
					<div className="flex flex-wrap items-end gap-2">
						<div className="flex flex-col gap-1">
							<Label htmlFor="ops-customer-name" className="text-xs">{m.OPS_CUSTOMER_NAME}</Label>
							<Input id="ops-customer-name" value={name} onChange={(e) => setName(e.target.value)} className="h-8 w-56 text-xs" />
						</div>
						<div className="flex flex-col gap-1">
							<Label htmlFor="ops-customer-licence" className="text-xs">{m.OPS_CUSTOMER_LICENCE}</Label>
							<Input id="ops-customer-licence" value={licenseId} onChange={(e) => setLicenseId(e.target.value)} className="h-8 w-48 text-xs" />
						</div>
						<div className="flex flex-col gap-1">
							<Label htmlFor="ops-customer-deployment" className="text-xs">{m.OPS_CUSTOMER_DEPLOYMENT}</Label>
							<Input id="ops-customer-deployment" value={deploymentId} onChange={(e) => setDeploymentId(e.target.value)} className="h-8 w-48 text-xs" />
						</div>
						<Button size="sm" className="h-8" disabled={busy || !name.trim()} onClick={() => void add()}>
							{m.OPS_ADD}
						</Button>
					</div>
					{connection ? <ConnectionOnce connection={connection} onDone={() => setConnection(null)} /> : null}
				</section>
			) : null}
			{customers.length ? (
				<div className="overflow-x-auto rounded-md border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
					<table className="w-full text-left text-xs">
						<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
							<tr>
								<th className="px-3 py-2 font-medium">{m.OPS_COL_CUSTOMER}</th>
								<th className="px-3 py-2 font-medium">{m.OPS_COL_TIER}</th>
								<th className="px-3 py-2 font-medium">{m.OPS_COL_RELAY}</th>
								<th className="px-3 py-2 font-medium">{m.OPS_COL_OPEN}</th>
							</tr>
						</thead>
						<tbody>
							{customers.map((c) => (
								<tr key={c.id} className="border-b border-stone-100 last:border-0 dark:border-stone-800">
									<td className="px-3 py-2">
										<Link href={`/ops/customers/${c.id}`} className="font-medium underline-offset-2 hover:underline">{c.name}</Link>
										<span className="ml-1 text-stone-500 dark:text-stone-400">{c.selfHosted ? m.OPS_SELF_HOSTED : m.OPS_SAAS}</span>
										{c.status !== "active" ? <span className="ml-1 text-red-700 dark:text-red-300">{m.OPS_DISABLED}</span> : null}
									</td>
									<td className="px-3 py-2">{c.tier ? m.MANAGED_TIER_LABEL[c.tier as "watch"] ?? c.tier : "—"}</td>
									<td className={`px-3 py-2 ${RELAY_TONE[c.relay]}`}>
										{m.OPS_RELAY_STATE[c.relay]}
										{c.lastBatchAt ? <span className="ml-1 text-stone-500 dark:text-stone-400">{formatDateTime(c.lastBatchAt)}</span> : null}
									</td>
									<td className="px-3 py-2">
										<Link href={`/ops?customerId=${c.id}`} className="underline-offset-2 hover:underline">{m.OPS_OPEN_COUNTS(c.open.total, c.open.critical, c.open.high)}</Link>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<p className="rounded-md border border-dashed border-stone-300 p-6 text-center text-xs text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.OPS_NO_CUSTOMERS}</p>
			)}
		</div>
	);
}
