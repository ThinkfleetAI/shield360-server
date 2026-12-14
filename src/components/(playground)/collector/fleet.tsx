"use client";

/**
 * Enrolled machines and what each has reported. Enrollment is the
 * authoritative list, so a machine that has never reported still appears —
 * that gap is what the screen is for.
 */

import { useCallback, useEffect } from "react";
import { Code2, Globe, Laptop, Network, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import IntermediateState from "@/components/(playground)/intermediate-state";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { formatDateTime } from "@/utils/date";
import Link from "next/link";
import { computerHref, personHref } from "@/lib/visibility/subject-links";

type FleetRow = {
	id: string;
	hostname: string;
	username: string;
	osType: string;
	arch: string;
	collectorVersion: string;
	/** SHIELD: machine (the collector), browser (the extension), proxy (the AI proxy) or ide (the VS Code extension); null when not enrolled. */
	kind?: "machine" | "browser" | "proxy" | "ide" | null;
	enrolledAt: string | null;
	lastSeenAt: string | null;
	revokedAt: string | null;
	responses: number;
	outputTokens: number;
};

const TOAST_ID = "collector-fleet";

// ClickHouse times are UTC without a marker; the shared formatter reads them
// that way and shows them in the reader's zone.
function formatWhen(value: string | null, never: string) {
	return formatDateTime(value, undefined, never);
}

export default function CollectorFleet() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, fireRequest, isFetched, isLoading } = useFetchWrapper<FleetRow[]>();
	const { fireRequest: revoke } = useFetchWrapper();

	const fetchData = useCallback(() => {
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/visibility/fleet",
			responseDataKey: "data",
		});
	}, [filter, fireRequest]);

	useEffect(() => {
		if (filter.timeLimit.start && filter.timeLimit.end && pingStatus === "success") fetchData();
	}, [filter, fetchData, pingStatus]);

	const handleRevoke = (row: FleetRow) => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		revoke({
			requestType: "DELETE",
			url: `/api/collector/devices/${row.id}`,
			successCb: () => {
				toast.success(m.COLLECTOR_FLEET_REVOKED, { id: TOAST_ID });
				fetchData();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	const loading = isLoading || !isFetched || pingStatus === "pending";
	const rows = data || [];

	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-sm font-medium">
					<Laptop className="size-4" />
					{m.COLLECTOR_FLEET_TITLE}
				</CardTitle>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.COLLECTOR_FLEET_DESCRIPTION}
				</p>
			</CardHeader>
			<CardContent className="p-0">
				{loading ? (
					<IntermediateState type="loading" classNames="h-40" />
				) : rows.length === 0 ? (
					<IntermediateState type="nodata" classNames="h-40">
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.COLLECTOR_FLEET_EMPTY}</p>
					</IntermediateState>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>{m.COLLECTOR_FLEET_COL_MACHINE}</TableHead>
								<TableHead>{m.COLLECTOR_FLEET_COL_KIND}</TableHead>
								<TableHead>{m.COLLECTOR_FLEET_COL_USER}</TableHead>
								<TableHead>{m.COLLECTOR_FLEET_COL_OS}</TableHead>
								<TableHead>{m.COLLECTOR_FLEET_COL_VERSION}</TableHead>
								<TableHead>{m.COLLECTOR_FLEET_COL_LAST_SEEN}</TableHead>
								<TableHead className="text-right">{m.COLLECTOR_FLEET_COL_RESPONSES}</TableHead>
								<TableHead>{m.COLLECTOR_FLEET_COL_STATUS}</TableHead>
								<TableHead />
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map((row) => (
								<TableRow key={row.id}>
									<TableCell className="font-medium">
										{row.hostname ? (
											<Link href={computerHref(row.hostname)} className="hover:underline">
												{row.hostname}
											</Link>
										) : (
											row.id
										)}
									</TableCell>
									<TableCell>
										{row.kind === "browser" ? (
											<Badge variant="outline" className="gap-1">
												<Globe className="size-3" />
												{m.COLLECTOR_FLEET_KIND_BROWSER}
											</Badge>
										) : row.kind === "proxy" ? (
											<Badge variant="outline" className="gap-1">
												<Network className="size-3" />
												{m.COLLECTOR_FLEET_KIND_PROXY}
											</Badge>
										) : row.kind === "ide" ? (
											<Badge variant="outline" className="gap-1">
												<Code2 className="size-3" />
												{m.COLLECTOR_FLEET_KIND_IDE}
											</Badge>
										) : row.kind === "machine" ? (
											<Badge variant="outline" className="gap-1">
												<Laptop className="size-3" />
												{m.COLLECTOR_FLEET_KIND_MACHINE}
											</Badge>
										) : null}
									</TableCell>
									<TableCell className="text-stone-500 dark:text-stone-400">
										{row.username ? (
											<Link href={personHref(row.username)} className="hover:underline">
												{row.username}
											</Link>
										) : null}
									</TableCell>
									<TableCell className="text-stone-500 dark:text-stone-400">
										{[row.osType, row.arch].filter(Boolean).join("/")}
									</TableCell>
									<TableCell className="text-stone-500 dark:text-stone-400">{row.collectorVersion}</TableCell>
									<TableCell className="text-stone-500 dark:text-stone-400">
										{formatWhen(row.lastSeenAt, m.COLLECTOR_FLEET_NEVER)}
									</TableCell>
									<TableCell className="text-right">{row.responses.toLocaleString()}</TableCell>
									<TableCell>
										{row.revokedAt ? (
											<Badge variant="destructive">{m.COLLECTOR_FLEET_STATUS_REVOKED}</Badge>
										) : row.responses > 0 ? (
											<Badge variant="secondary">{m.COLLECTOR_FLEET_STATUS_ACTIVE}</Badge>
										) : (
											<Badge variant="outline">{m.COLLECTOR_FLEET_STATUS_QUIET}</Badge>
										)}
									</TableCell>
									<TableCell className="text-right">
										{!row.revokedAt && row.enrolledAt && (
											<Button size="sm" variant="ghost" onClick={() => handleRevoke(row)}>
												<Trash2 className="mr-1.5 size-3.5" />
												{m.COLLECTOR_FLEET_REVOKE}
											</Button>
										)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	);
}
