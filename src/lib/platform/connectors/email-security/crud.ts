import { pullCrud } from "../pull/crud";
import {
	EMAIL_SECURITY_CONNECTOR_PREFIX,
	EMAIL_SECURITY_SECRET_FIELDS,
	EMAIL_SECURITY_SETTING_KEYS,
	EMAIL_SECURITY_URL_SETTINGS,
	type EmailSecurityConnectorType,
	isEmailSecurityConnectorType,
} from "./descriptors";

export const emailSecurityConnectors = pullCrud<EmailSecurityConnectorType>({
	category: "email_security",
	prefix: EMAIL_SECURITY_CONNECTOR_PREFIX,
	isType: isEmailSecurityConnectorType,
	settingKeys: EMAIL_SECURITY_SETTING_KEYS,
	secretFields: EMAIL_SECURITY_SECRET_FIELDS,
	urlSettings: EMAIL_SECURITY_URL_SETTINGS,
	validate(type, s) {
		if (type === "m365_mail" && (!s.tenantId || !s.clientId)) {
			return "Set the directory (tenant) ID and the application (client) ID.";
		}
		return null;
	},
});
