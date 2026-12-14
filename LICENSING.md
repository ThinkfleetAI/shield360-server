# Licensing

Shield360 is **open core**. Most of the platform is free and open under the
Apache License 2.0. A small set of enterprise and commercial-core directories
are **source-available** under the Elastic License 2.0.

## What license applies where

| Area | License | What it is |
|------|---------|------------|
| Everything not listed below | **Apache-2.0** | The core platform: collector, SDKs, CLI, Edge, rules engine, console UI, and all shared libraries. |
| `src/ee/**` | **Elastic License 2.0** | Enterprise features (RBAC, audit, billing, entitlements, policy bundle). |
| `src/lib/licensing/**` | **Elastic License 2.0** | Self-hosted license verification and enforcement. |
| Hosted multi-tenant proxy | **Elastic License 2.0** | The managed-SaaS proxy layer (tenant isolation, billing resolution): `src/app/api/internal/hosted-proxy/**`, `src/lib/platform/collector/hosted-proxy.ts`, and the collector hosted-proxy setup component. |

Each Elastic-licensed directory carries its own `LICENSE` file. Elastic-licensed
files that do not sit in a dedicated directory carry an Elastic License 2.0
header instead. The repository root `LICENSE` is Apache-2.0 and governs
everything else. Where a file's license is not obvious from its path, the
nearest `LICENSE` file above it in the tree, or the file's own header, governs.

## What the Elastic License 2.0 allows and forbids

You may read, use, modify, and self-host the Elastic-licensed code for free.
You may **not**:

- offer it to third parties as a hosted or managed service that exposes a
  substantial set of its features; or
- move, change, disable, or circumvent the license-key functionality.

See `tools/oss/licenses/ELASTIC-LICENSE-2.0.txt` for the full text.

## Why open core

Opening the platform lets others run, learn from, and contribute to Shield360.
Keeping the enterprise and licensing directories source-available protects the
project's ability to sustain commercial development. The copyright holder
(ThinkFleet) retains all rights in the code and may offer it under separate
commercial terms; the public licenses here govern only what others may do.

## Contributing

Contributions are accepted under the license of the directory they touch
(Apache-2.0 or Elastic License 2.0). By contributing you agree your
contribution is licensed on those terms and sign off under the Developer
Certificate of Origin.
