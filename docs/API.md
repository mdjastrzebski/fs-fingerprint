# API reference

## `calculateFingerprint`

```ts
async function calculateFingerprint(
  basePath: string, // Base path to resolve "files" and "ignores" patterns
  options?: {
    files?: string[]; // Glob patterns to include (default: all)
    ignores?: string[]; // Glob patterns to exclude (default: none)
    contentInputs?: ContentInput[]; // Additional inputs: text, JSON, envs, etc.
    hashAlgorithm?: string; // Hash algorithm (default: "sha1")
    gitIgnore?: boolean; // Exclude git-ignored files (default: true)
  },
): Promise<Fingerprint>;
```

Generates a fingerprint hash from the filesystem state under `basePath`.

Git-ignored paths are excluded by default. A literal (non-glob) path in `files`, such as `node_modules/some-pkg/` or `.env.local`, is included even when git ignores it. If it is a git-ignored directory, all of its content is included, also for `dir/*` ignore patterns, for directories with tracked files, and for directories that ignore themselves with a `*` rule in their own `.gitignore` (such as Python virtualenvs), also when it re-includes placeholder files (`!.gitignore`, `!.gitkeep`, or `!.keep`). If that `.gitignore` re-includes other files (such as `!*.js`), the directory counts as a regular directory. If it is a regular directory, git-ignored paths inside it are still excluded. A directory where a negated rule re-includes a subdirectory (such as `packages/*` with `!packages/a/`) counts as a regular directory, but one where only files are re-included (such as `dist/*` with `!dist/.gitkeep`) counts as git-ignored. A rule that matches only subdirectories (`dir/*/` or `dir/**/`) does not make `dir` git-ignored. Your `ignores` and negated `files` patterns (such as `!dist/**`) always apply. Glob patterns never pull in git-ignored paths. Set `gitIgnore: false` to include all of them.

Only the `.gitignore` files of the repository count. Personal excludes (a global gitignore set with `core.excludesFile`, and `.git/info/exclude`) are not applied, so that the same files give the same hash on every machine.

Paths with glob characters, such as `app/(tabs)/.env` or `app/[id]/`, are read as glob patterns. To list them as literal paths, escape these characters: `app/\\(tabs\\)/.env` in a string literal.

If git ignores `basePath` itself (for example, a build output directory such as `dist/`), all of its content is included, the same as for a git-ignored directory listed in `files`. Git-ignored paths outside of `basePath`, reached through `../`, are still excluded.

Dotfiles and dot-directories (e.g. `.env`, `.github/`) are matched like any other path. `.git` entries and OS metadata files (`.DS_Store`, `Thumbs.db`) are always excluded. To leave out dotfiles, add `"**/.*"` to `ignores`.

Throws if `basePath` is not a non-empty string (`TypeError`), does not exist, is not a directory, or cannot be accessed. The underlying filesystem error, when present, is attached as `cause`.

With `gitIgnore` enabled, git ignores are skipped without an error only if `git` is not installed, or `basePath` is not in a git work tree (also inside a `.git` directory or a bare repository). Any other git failure, such as "detected dubious ownership" or a broken repository, throws an error with the git message and the original error as `cause`. Set `gitIgnore: false` to turn git support off.

```ts
const fp = await calculateFingerprint("./my-project", {
  files: ["src/**/*.ts"],
  ignores: ["**/*.test.ts"],
  hashAlgorithm: "sha256",
});

console.log(fp.hash); // "a1b2c3..."
```

## `calculateFingerprintSync`

```ts
function calculateFingerprintSync(
  basePath: string, // Base path to resolve "files" and "ignores" patterns
  options?: {
    files?: string[]; // Glob patterns to include (default: all)
    ignores?: string[]; // Glob patterns to exclude (default: none)
    contentInputs?: ContentInput[]; // Additional inputs: text, JSON, envs, etc.
    hashAlgorithm?: string; // Hash algorithm (default: "sha1")
    gitIgnore?: boolean; // Exclude git-ignored files (default: true)
  },
): Fingerprint;
```

Synchronous version of `calculateFingerprint`. Same parameters, same return type.

The async version is generally faster because it reads files in parallel. In practice, this difference shows mainly on higher-end machines. On standard GitHub CI runners (`ubuntu-latest`), the sync version is about 2x faster.

## Content input helpers

These functions create `ContentInput` objects for use with the `contentInputs` option. They let you include non-file data in the fingerprint.

### `textContent`

```ts
function textContent(key: string, text: string, options?: { secret?: boolean }): ContentInput;
```

Creates an input from a plain text string.

```ts
const fp = await calculateFingerprint("./my-project", {
  contentInputs: [textContent("version", "1.0.0")],
});
```

### `jsonContent`

```ts
function jsonContent(key: string, json: unknown, options?: { secret?: boolean }): ContentInput;
```

Creates an input from a JSON-serializable value. Object keys are sorted before hashing, so property order doesn't affect the fingerprint.

```ts
const fp = await calculateFingerprint("./my-project", {
  contentInputs: [jsonContent("deps", { react: "^19.0.0", typescript: "~5.7.0" })],
});
```

### `envContent`

```ts
function envContent(key: string, envs: string[], options?: { secret?: boolean }): ContentInput;
```

Creates an input from environment variable values. Pass an array of variable names.

```ts
const fp = await calculateFingerprint("./my-project", {
  contentInputs: [envContent("build-env", ["NODE_ENV", "CI"], { secret: true })],
});
```

The `secret` option (available on all three helpers) omits the clear-text content from the fingerprint output while still including it in the hash.

## `getGitIgnoredPaths`

```ts
function getGitIgnoredPaths(basePath: string, options?: { entireRepo?: boolean }): string[];
```

Returns paths ignored by the `.gitignore` files of the repository, by running `git ls-files`. Git must be installed and available in PATH. Personal excludes (`core.excludesFile` and `.git/info/exclude`) are not applied.

This function throws if the directory is not inside a git repository.

**Options**

- `entireRepo` -- set to `true` when `basePath` is not the git root to search the entire repository for ignored paths. Returned paths are always relative to `basePath`.

## Types

### `FingerprintOptions`

```ts
interface FingerprintOptions {
  files?: readonly string[]; // Glob patterns to include (default: "**")
  ignores?: readonly string[]; // Glob patterns to exclude (default: none)
  contentInputs?: readonly ContentInput[];
  hashAlgorithm?: HashAlgorithm; // Default: "sha1"
  gitIgnore?: boolean; // Exclude git-ignored files (default: true)
}
```

### `Fingerprint`

```ts
interface Fingerprint {
  hash: string; // Combined fingerprint hash
  files: FileHash[]; // Individual file hashes
  content: ContentHash[]; // Individual content input hashes
}
```

### `FileHash`

```ts
interface FileHash {
  path: string;
  hash: string;
}
```

### `ContentHash`

```ts
interface ContentHash {
  key: string;
  hash: string;
  content?: string; // Omitted when secret is true
}
```

### `ContentInput`

```ts
interface ContentInput {
  key: string;
  content: string;
  secret?: boolean;
}
```

### `HashAlgorithm`

```ts
type HashAlgorithm = "sha1" | "sha256" | "sha512" | (string & {});
```

Any algorithm supported by Node.js `crypto.createHash` works. TypeScript will auto-suggest the three common ones.
