export type ApiKey = {
	apiKey?: string;
	apiKeyPreview?: string;
	createdAt: string;
	createdByUser: {
		email: string;
	};
	id: string;
	lastUsedAt?: string | null;
	name: string;
};
