"use client";

import { FileUp } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import UploadProtection from "@/components/(playground)/security/uploads/upload-protection";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: uploads — Security → Application security → Uploads. The routes authorize; this only shows and edits.
export default function UploadsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.UPLOADS_EYEBROW} title={m.UPLOADS_TITLE} description={m.UPLOADS_PURPOSE} icon={<FileUp className="h-4 w-4" />} tone={HEADER_TONE} />
			<FeatureAccess access="compliance.dataprotection.view" requireProject>
				<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
					<UploadProtection />
				</section>
			</FeatureAccess>
		</div>
	);
}
