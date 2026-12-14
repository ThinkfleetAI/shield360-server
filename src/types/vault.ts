export interface Secret {
	id: string;
	key: string;
	value: string;
	tags: string[];
	created_by: string;
	created_at: string;
	updated_by: string;
	updated_at: string;
}

export interface SecretInput extends Omit<Secret, "id"> {
	id?: string;
	/**
	 * Instead of a value: where the value lives in an external secrets store.
	 * Stored in place of the value and fetched from the store when read.
	 */
	reference?: { store: string; name: string; field?: string; version?: string };
}

export interface SecretGetFilters {
	databaseConfigId?: string;
	createdBy?: string;
	tags?: string[];
	key?: string;
}

export interface SecretGetFiltersWithApiKey extends SecretGetFilters {
	apiKey: string;
}
