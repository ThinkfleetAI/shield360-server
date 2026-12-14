import { redirect } from "next/navigation";
import { LOGS_TRACES_PATH } from "@/lib/platform/logs/links";

export default function Page() {
	redirect(LOGS_TRACES_PATH);
	return null;
}
