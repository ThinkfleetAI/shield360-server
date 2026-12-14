import getMessage from "@/constants/messages";

export type SettingsTab = {
	value: string;
	label: string;
	path: string;
};

export function getSettingsTabs(): SettingsTab[] {
	const messages = getMessage();

	// The hosted edition's Team, Subscription and Billing links are not added
	// here: nothing calls this, and the sidebar in `constants/sidebar.tsx` is
	// what actually renders navigation. Two lists would mean one of them
	// quietly going stale.
	return [
		{ value: "profile", label: messages.USER_PROFILE, path: "/settings/profile" },
		{ value: "api-keys", label: messages.API_KEYS, path: "/settings/api-keys" },
	];
}
