// Choices the connector forms offer, kept apart from the source adapters so
// browser code can use them without pulling in server-side HTTP.
export const DATADOG_SITES = ["datadoghq.com", "us3.datadoghq.com", "us5.datadoghq.com", "datadoghq.eu", "ap1.datadoghq.com", "ddog-gov.com"] as const;
export const RAPID7_REGIONS = ["us", "us2", "us3", "eu", "ca", "au", "ap"] as const;
