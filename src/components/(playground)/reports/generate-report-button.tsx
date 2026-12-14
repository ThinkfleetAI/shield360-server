"use client";

/**
 * SHIELD: the report center — generate a CVE impact report from where the
 * CVE is shown (Known CVEs), without leaving the Security workspace: one
 * advisory, or every open CVE. The report is kept in the report center's
 * history; once generated, a link opens it in a new tab. The server checks
 * the permission, module and environment.
 */

import { useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

const CENTER_URL = "/api/reports/center";

export default function GenerateCveReportButton({ advisory }: { advisory?: string }) {
	const m = getMessage();
	const [state, setState] = useState<{ kind: "idle" } | { kind: "busy" } | { kind: "done"; id: string } | { kind: "error"; message: string }>({ kind: "idle" });
	const run = async () => {
		setState({ kind: "busy" });
		try {
			const response = await fetch(CENTER_URL, {
				method: "POST",
				headers: { ...getRequestHeaders({}), "Content-Type": "application/json" },
				body: JSON.stringify({ type: "cve_impact", windowDays: 7, ...(advisory ? { advisory } : {}) }),
			});
			const body = (await response.json().catch(() => ({}))) as { data?: { id: string }; err?: string };
			if (!response.ok || !body.data) return setState({ kind: "error", message: body.err || m.RC_GENERATE_FAILED });
			setState({ kind: "done", id: body.data.id });
		} catch {
			setState({ kind: "error", message: m.RC_GENERATE_FAILED });
		}
	};
	return (
		<FeatureAccess access="report_center.read" hideWhenDenied>
			<span className="inline-flex flex-wrap items-center gap-2 text-sm">
				<Button size="sm" variant="outline" onClick={() => void run()} disabled={state.kind === "busy"}>
					{state.kind === "busy" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" /> : <FileText className="mr-1 h-4 w-4" aria-hidden="true" />}
					{advisory ? m.RC_GENERATE_CVE_ONE : m.RC_GENERATE_CVE_ALL}
				</Button>
				{state.kind === "done" ? (
					<a className="text-sky-700 underline dark:text-sky-400" href={`${CENTER_URL}/${encodeURIComponent(state.id)}`} target="_blank" rel="noopener noreferrer">
						{m.RC_VIEW}
					</a>
				) : null}
				{state.kind === "error" ? (
					<span role="alert" className="text-red-700 dark:text-red-300">
						{state.message}
					</span>
				) : null}
			</span>
		</FeatureAccess>
	);
}
