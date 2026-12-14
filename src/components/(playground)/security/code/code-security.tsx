"use client";

/**
 * SHIELD: Security → Code — findings, scan history and components from
 * `shield360 scan`, and (Repositories) the per-repository dependency scanning
 * switch. `?scan=<id>` (the link the CLI prints) opens Findings on
 * that scan, with its target, time, commit and branch.
 */

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import type { CodeScanHistory, CodeScanSummary } from "@/lib/security/code/types";
import CodeComponents from "./code-components";
import CodeFindings, { type Filters } from "./code-findings";
import CodeRepositories from "./code-repositories";
import CodeScans from "./code-scans";
import { HISTORY_API, LoadState, useCodeSecurityLoad } from "./shared";
import { VULNERABILITIES_PATH } from "@/lib/security/vulnerabilities/links";

const SCAN_ID = /^[A-Za-z0-9_-]{1,64}$/;
type Tab = "findings" | "scans" | "components" | "repositories";

export default function CodeSecurity() {
	const m = getMessage();
	const params = useSearchParams();
	const router = useRouter();
	const pathname = usePathname();
	const linked = params?.get("scan") || "";
	const scanId = SCAN_ID.test(linked) ? linked : null;
	const [tab, setTab] = useState<Tab>("findings");
	const [picked, setPicked] = useState<CodeScanSummary | null>(null);
	// Filters a repository row opens Findings with; the key remounts Findings so they apply.
	const [preset, setPreset] = useState<{ key: number; filters: Partial<Filters> }>({ key: 0, filters: {} });
	const deepLink = useCodeSecurityLoad<CodeScanHistory>(scanId ? `${HISTORY_API}?scan=${encodeURIComponent(scanId)}` : null);

	// A new deep link replaces a scan picked on the Scans tab.
	useEffect(() => setPicked(null), [scanId]);

	const scan = picked ?? (scanId && deepLink.load.state === "ready" ? deepLink.load.data.scan : null);
	const clearScan = () => {
		setPicked(null);
		// SHIELD: security consolidation — only ?scan= goes: the rest of the address (the Vulnerabilities tab) stays.
		if (scanId) {
			const rest = new URLSearchParams(params?.toString() ?? "");
			rest.delete("scan");
			const query = rest.toString();
			router.replace(`${pathname || VULNERABILITIES_PATH}${query ? `?${query}` : ""}`);
		}
	};

	return (
		<Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex flex-col gap-4">
			<TabsList className="self-start">
				<TabsTrigger value="findings">{m.CODE_SECURITY_TAB_FINDINGS}</TabsTrigger>
				<TabsTrigger value="scans">{m.CODE_SECURITY_TAB_SCANS}</TabsTrigger>
				<TabsTrigger value="components">{m.CODE_SECURITY_TAB_COMPONENTS}</TabsTrigger>
				<TabsTrigger value="repositories">{m.CODE_REPO_SCAN_TAB}</TabsTrigger>
			</TabsList>
			<TabsContent value="findings" className="mt-0">
				{scanId && !picked && deepLink.load.state !== "ready" ? (
					<LoadState load={deepLink.load} pending={deepLink.pending} onRetry={() => void deepLink.reload()} />
				) : (
					<CodeFindings key={preset.key} scan={scan} onClearScan={clearScan} preset={preset.filters} />
				)}
			</TabsContent>
			<TabsContent value="scans" className="mt-0">
				<CodeScans
					onShowFindings={(s) => {
						setPicked(s);
						setTab("findings");
					}}
				/>
			</TabsContent>
			<TabsContent value="components" className="mt-0">
				<CodeComponents />
			</TabsContent>
			<TabsContent value="repositories" className="mt-0">
				<CodeRepositories
					onShowFindings={(app) => {
						// A repository's latest results, not a scan picked or linked earlier.
						clearScan();
						setPreset((p) => ({ key: p.key + 1, filters: { app, targetType: "repository" } }));
						setTab("findings");
					}}
				/>
			</TabsContent>
		</Tabs>
	);
}
