"use client";

import { useSearchParams } from "next/navigation";
import SubjectDetails from "@/components/(playground)/collector/subject-details";

// One person's details. See SubjectDetails.
export default function PersonPage() {
	return <SubjectDetails kind="person" name={useSearchParams().get("user") || ""} />;
}
