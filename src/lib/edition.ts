export const EDITIONS = ["oss", "enterprise", "cloud"] as const;

export type Shield360Edition = (typeof EDITIONS)[number];

export function getShield360Edition(): Shield360Edition {
	const edition = process.env.SHIELD360_EDITION;

	if (edition === "enterprise" || edition === "cloud") {
		return edition;
	}

	return "oss";
}

export function isEnterpriseEdition() {
	return getShield360Edition() === "enterprise";
}

export function isCloudEdition() {
	return getShield360Edition() === "cloud";
}
