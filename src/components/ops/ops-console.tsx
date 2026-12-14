"use client";

// SHIELD: operator console — the home screen: the queue, or the customers.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import OpsCustomers, { type CustomerRow } from "@/components/ops/ops-customers";
import OpsQueue from "@/components/ops/ops-queue";
import { OpsHeader, OpsLoadState, opsFetch, type Loaded } from "@/components/ops/ops-shared";

type CustomersData = { customers: CustomerRow[]; viewer: { name: string; admin: boolean } };

export default function OpsConsole() {
	const params = useSearchParams();
	const view = params.get("view") === "customers" ? "customers" : "queue";
	const initialCustomerId = params.get("customerId");
	const [loaded, setLoaded] = useState<Loaded<CustomersData>>({ state: "loading" });

	const load = useCallback(async () => {
		const result = await opsFetch<CustomersData>("/api/ops/customers");
		setLoaded(result.ok ? { state: "ready", data: result.data } : { state: "failed", message: result.message, mfa: result.mfa });
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const names = useMemo(() => (loaded.state === "ready" ? Object.fromEntries(loaded.data.customers.map((c) => [c.id, c.name])) : {}), [loaded]);

	return (
		<div className="flex flex-col">
			<OpsHeader current={view} />
			{loaded.state !== "ready" ? (
				<OpsLoadState loaded={loaded} onRetry={() => void load()} />
			) : view === "customers" ? (
				<OpsCustomers customers={loaded.data.customers} admin={loaded.data.viewer.admin} onChanged={load} />
			) : (
				<OpsQueue customerNames={names} initialCustomerId={initialCustomerId} />
			)}
		</div>
	);
}
