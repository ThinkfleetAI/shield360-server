"use client";

import { useParams } from "next/navigation";
import SloDetail from "@/components/(playground)/slos/slo-detail";

// SHIELD: service level objectives — one SLO.
export default function TelemetrySloPage() {
	const params = useParams<{ id: string }>();
	return <SloDetail key={params.id} id={params.id} />;
}
