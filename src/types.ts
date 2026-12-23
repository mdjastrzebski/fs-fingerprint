type StringWithAutoSuggest<T> = (string & {}) | T;

/**
 * Hashing algorithm to use
 * Common values: "sha1", "sha256", "sha512", etc.
 * TypeScript will auto-suggest these values, but other valid hash algorithms are allowed.
 */
export type HashAlgorithm = StringWithAutoSuggest<"sha1" | "sha256" | "sha512">;

export interface FingerprintOptions {
  /**
   * Glob patterns indicating files (and directories) to include (default: '**' - all).
   *
   * Dotfiles and dot-directories (e.g. `.env`, `.github/`) are matched like any other path.
   * `.git`, `.DS_Store` and `Thumbs.db` entries are always excluded.
   */
  files?: readonly string[];

  /** Glob patterns indicating files (and directories) to ignore (default: none) */
  ignores?: readonly string[];

  /** Extra inputs to include in the fingerprint: text, json, etc (default: none) */
  contentInputs?: readonly ContentInput[];

  /** Hashing algorithm to use (default: "sha1") */
  hashAlgorithm?: HashAlgorithm;

  /**
   * Whether to ignore files ignored by Git (default: true).
   *
   * When enabled, the fingerprint proceeds without git ignores if git is not installed
   * or `basePath` is not in a git repository. Other git errors (e.g. dubious ownership)
   * are thrown.
   * Literal (non-glob) paths in `files`, e.g. `node_modules/some-pkg/`, are included
   * even when git ignores them. Set to `false` to hash all git-ignored files too.
   */
  gitIgnore?: boolean;
}

/**
 * Internal fingerprint config. Can change without semver.
 */
export interface Config {
  basePath: string;
  hashAlgorithm?: HashAlgorithm;
}

export interface ContentInput {
  /** The key to identify the content */
  key: string;

  /** The content to hash */
  content: string;

  /**
   * Whether to omit the clear-text content from the fingerprint manifest.
   * It will still be included in the fingerprint hash.
   * (default: false)
   * */
  secret?: boolean;
}

/**
 * Unique fingerprint hash representing the matched files paths and content, as well as passed content inputs
 * */
export interface Fingerprint {
  /** The fingerprint hash */
  hash: string;

  /** Files included in the fingerprint hash */
  files: FileHash[];

  /** Content included in the fingerprint hash */
  content: ContentHash[];
}

export interface FileHash {
  path: string;
  hash: string;
}

export interface ContentHash {
  key: string;
  hash: string;

  content?: string;
}
