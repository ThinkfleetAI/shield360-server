import { notFound } from "next/navigation";
import { Suspense } from "react";
import UiGallery from "./gallery";

// SHIELD: dev-only component gallery. Production builds answer 404 unless the
// server runs with SHIELD360_UI_GALLERY=1 (used for design review screenshots).
export const dynamic = "force-dynamic";

export default function UiGalleryPage() {
	if (process.env.NODE_ENV === "production" && process.env.SHIELD360_UI_GALLERY !== "1") notFound();
	return (
		<Suspense>
			<UiGallery />
		</Suspense>
	);
}
