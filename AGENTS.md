# AGENTS.md

This file provides guidance to AI Agents when working with code in this repository.

## Commands

```bash
node --run test                                                # Run tests once on Node.js (Vitest)
bun test                                                       # Run tests once on Bun (Bun's test runner)
node --run test -- --coverage                                  # Run tests with coverage
node --run test -- src/__tests__/fingerprint.test.ts           # Run a single test file
node --run build                                               # Build (clean + tsdown)
node --run typecheck                                           # TypeScript type checking
node --run lint                                                # oxlint
node --run format:check                                        # Check formatting and import order (oxfmt)
node --run format                                              # Auto-format and sort imports (oxfmt)
node --run validate                                            # Full validation (typecheck + lint + test + format)
node --run bench                                               # Run benchmarks
```

## Architecture

**fs-fingerprint** is an ESM-only TypeScript library that generates deterministic fingerprint hashes from filesystem state and arbitrary content inputs. Node.js is the main runtime. Bun is the package manager, and a secondary runtime that is tested for compatibility. tsdown does the bundling.

### Core Flow

`calculateFingerprint(basePath, options)` (async) and `calculateFingerprintSync` (sync) are the main entry points. The pipeline is:

1. **Resolve ignores** — merge user-provided `ignores` patterns with `.gitignore` paths (if `gitIgnore: true`), using `git ls-files` to discover ignored files
2. **Discover files** — glob matching via `tinyglobby` (the only runtime dependency)
3. **Hash files** — content-based hashing of each matched file (async variant uses `Promise.all`)
4. **Hash content inputs** — process `textContent`, `jsonContent`, `envContent` entries (JSON inputs get key-sorted for determinism)
5. **Merge** — combine sorted file and content hashes into a single fingerprint hash

### Module Layout

- `src/fingerprint.ts` — orchestrates the fingerprint pipeline (async + sync)
- `src/inputs/file.ts` — reads and hashes individual files
- `src/inputs/content.ts` — hashes non-file inputs (text, JSON, env vars); `secret` flag omits cleartext from output while still hashing
- `src/utils.ts` — `hashData`, `mergeHashes`, glob helpers, sorting
- `src/git.ts` — `getGitIgnoredPaths` via `git ls-files`, git root detection
- `src/types.ts` — shared types; the public ones (`FingerprintOptions`, `Fingerprint`, `FileHash`, `ContentHash`, etc.) are re-exported by name from `src/index.ts`, while `Config` stays internal
- `src/constants.ts` — `NULL_HASH = "(null)"`, `DEFAULT_HASH_ALGORITHM = "sha1"`
- `test-utils/` — shared test helpers for assertions, formatting, and temp filesystem setup

### Key Design Decisions

- **Flat manifest**: file paths are part of the fingerprint, so renames change the hash even if content is unchanged
- **Content-only file hashing**: file hashes are based solely on content, not metadata
- **Both async and sync APIs** with identical interfaces and results
- **ESM-only** (no CommonJS output)
- **Node.js >= 22.12** required

## Testing

CI runs the same test files with Vitest on Node.js (the minimum supported version and 24) and with `bun test` on Bun. Tests import from `vitest`, which `bun test` also accepts, so use only features that both runners support. Test files live in `__tests__/` directories colocated with source. Vitest is configured in `vitest.config.ts`, and `bun test` in `bunfig.toml`. Tests create temporary directories for filesystem assertions — see `test-utils/fs.ts` for helpers.

## Linting

Oxlint is configured in `.oxlintrc.json`. Notable rules:

- TypeScript inline type imports enforced
- `.only` and `.skip` are forbidden in test files

Import order is enforced by `oxfmt` (`sortImports` in `.oxfmtrc.json`), not by the linter.

## Dependency updates

See [`contributing/deps-update.md`](contributing/deps-update.md) for update groups, caps, and their end conditions.

## Reference Implementations

`refs/` contains git submodules of other fingerprinting implementations. Consult them when designing new features, choosing reasonable defaults, or checking best practices (e.g. which inputs to hash, ignore handling, git integration, performance tricks):

- `refs/expo-fingerprint/packages/@expo/fingerprint` — `@expo/fingerprint`, closest in scope (sources with reasons, config file)
- `refs/nx/packages/nx/src/hasher`, `refs/nx/packages/nx/src/native` — Nx task hashing (TS + Rust native hashers per input type)
- `refs/turborepo/crates/turborepo-{scm,hash,task-hash,...}` — Turborepo hashing via git object hashes
- `refs/folder-hash` — `folder-hash`, simple recursive directory hashing library

These are read-only references: never modify them or import from them. Nx and Turborepo are sparse checkouts, so only the hashing-related paths are present. `refs/` is excluded from typecheck, lint, and formatting.
