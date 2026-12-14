"use client";

// SHIELD: four-pillar billing (OWNER 2026-11-18) — Shield360 Cloud keeps
// telemetry only in Shield360-managed ClickHouse. An environment made before
// that rule on the customer's own ClickHouse keeps working; its admins are
// told it is no longer supported and how to get it moved. The server names
// the environments (lib/tenancy/byo-clickhouse-server.ts), never their server.

import { AlertTriangle } from "lucide-react";
import getMessage from "@/constants/messages";

export type ByoEnvironment = { id: string; name: string; environment: string };

export default function ByoClickHouseNotice({ environments }: { environments: ByoEnvironment[] }) {
	const m = getMessage();
	if (!environments.length) return null;
	const names = environments.map((e) => `${e.name} (${e.environment})`).join(", ");
	return (
		<div
			role="status"
			data-testid="byo-clickhouse-notice"
			className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
		>
			<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
			<div className="flex min-w-0 flex-col gap-1">
				<p className="font-semibold">{m.BYO_CLICKHOUSE_NOTICE_TITLE}</p>
				<p className="text-xs">{m.BYO_CLICKHOUSE_NOTICE_BODY(names)}</p>
				<a href={m.BYO_CLICKHOUSE_SUPPORT_URL} target="_blank" rel="noreferrer" className="text-xs font-medium underline">
					{m.BYO_CLICKHOUSE_NOTICE_CONTACT}
				</a>
			</div>
		</div>
	);
}
