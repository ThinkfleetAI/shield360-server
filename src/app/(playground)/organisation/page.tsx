import { redirect } from "next/navigation";
import OrganisationPage from "@/components/(playground)/organisation/organisation-page";

export default async function OrganisationRoutePage(props: { searchParams: Promise<{ tab?: string }> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	if (searchParams.tab === "projects") {
		redirect("/organisation/projects");
	}

	return <OrganisationPage />;
}
