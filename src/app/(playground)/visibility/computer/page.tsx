"use client";

import { useSearchParams } from "next/navigation";
import SubjectDetails from "@/components/(playground)/collector/subject-details";
// SHIELD: a browser extension has its own view; it sends no computer telemetry.
import ExtensionDetails from "@/components/(playground)/collector/extension-details";
import { isBrowserDevice } from "@/lib/platform/collector/browser-device";

// One computer's details: who used it, what it ran, what its AI use cost.
// See SubjectDetails.
export default function ComputerPage() {
	const host = useSearchParams().get("host") || "";
	// SHIELD: `browser:<id>` is the browser extension — see ExtensionDetails.
	if (isBrowserDevice(host)) return <ExtensionDetails host={host} />;
	return <SubjectDetails kind="computer" name={host} />;
}
