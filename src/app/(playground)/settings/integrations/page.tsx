"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Settings → Integrations. SIEM and security tools is the only integration
// here today, so the section opens on it.
export default function IntegrationsSettingsPage() {
	const router = useRouter();
	useEffect(() => {
		router.replace("/settings/integrations/siem");
	}, [router]);
	return null;
}
