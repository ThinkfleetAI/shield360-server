import { redirect } from "next/navigation";
import { trafficRedirectHref } from "@/lib/security/live/directions";

// SHIELD: one Live view — Live traffic is the outbound direction of
// Security → Live now. Old links land there with their query kept.
export default async function LiveTrafficPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(trafficRedirectHref(await searchParams));
}
