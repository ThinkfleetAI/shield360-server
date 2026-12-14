// SHIELD: Shield360 Edge download constants that the browser may read too
// (edge-dist.ts reads the file system and stays on the server).

/**
 * The container image, released by .github/workflows/release-edge.yml into
 * the private registry self-hosted customers already have access to. Its
 * tags carry EDGE_TAG_PREFIX (edge-1.0.2, edge-latest).
 */
export const EDGE_IMAGE = "123456789012.dkr.ecr.us-east-2.amazonaws.com/shield360-selfhosted";
export const EDGE_TAG_PREFIX = "edge-";
