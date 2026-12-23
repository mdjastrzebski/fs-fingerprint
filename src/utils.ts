import { createHash } from "node:crypto";
import * as nodePath from "node:path";
import { escapePath, glob, globSync, isDynamicPattern } from "tinyglobby";

import { DEFAULT_HASH_ALGORITHM, NULL_HASH } from "./constants.js";
import { unescapePath } from "./git.js";
import type { Config, ContentHash, FileHash, Fingerprint } from "./types.js";

/** Hashes string or binary data using the configured algorithm. */
export function hashData(content: string | Uint8Array, config: Config) {
  /** @internal "null" algorithm skips hashing — used for testing only */
  if (config.hashAlgorithm === "null") {
    return NULL_HASH;
  }

  const hasher = createHash(config.hashAlgorithm ?? DEFAULT_HASH_ALGORITHM);
  hasher.update(content);
  return hasher.digest("hex");
}

/** Combines sorted file and content hashes into a single {@link Fingerprint}. */
export function mergeHashes(
  fileHashes: readonly FileHash[],
  contentHashes: readonly ContentHash[],
  config: Config,
): Fingerprint {
  const sortedFileHashes = sortBy([...fileHashes], (h) => h.path);
  const sortedContentHashes = sortBy([...contentHashes], (h) => h.key);
  /** @internal "null" algorithm skips hashing — used for testing only */
  if (config.hashAlgorithm === "null") {
    return {
      hash: NULL_HASH,
      files: sortedFileHashes,
      content: sortedContentHashes,
    };
  }

  const hasher = createHash(config.hashAlgorithm ?? DEFAULT_HASH_ALGORITHM);
  for (const file of sortedFileHashes) {
    hasher.update(file.path);
    hasher.update("\0");
    hasher.update(file.hash);
    hasher.update("\0\0");
  }

  hasher.update("\0\0");

  for (const entry of sortedContentHashes) {
    hasher.update(entry.key);
    hasher.update("\0");
    hasher.update(entry.hash);
    hasher.update("\0\0");
  }

  return {
    hash: hasher.digest("hex"),
    files: sortedFileHashes,
    content: sortedContentHashes,
  };
}

export type GetInputFilesOptions = {
  files?: readonly string[];
  ignores?: readonly string[];
};

/** Discovers files matching the given glob patterns, returned sorted. */
export async function getInputFiles(
  basePath: string,
  { files = ["**"], ignores }: GetInputFilesOptions,
): Promise<string[]> {
  const paths = await glob(files, getGlobOptions(basePath, files, ignores));

  return withoutAlwaysIgnored(paths).sort();
}

/** Synchronous version of {@link getInputFiles}. */
export function getInputFilesSync(
  basePath: string,
  { files = ["**"], ignores }: GetInputFilesOptions,
): string[] {
  const paths = globSync(files, getGlobOptions(basePath, files, ignores));

  return withoutAlwaysIgnored(paths).sort();
}

/** Merges path lists from several globs into one sorted, de-duplicated list. */
export function mergePaths(pathLists: string[][]): string[] {
  if (pathLists.length === 1) {
    return pathLists[0] ?? [];
  }

  return [...new Set(pathLists.flat())].sort();
}

/** Whether `tinyglobby` excludes matches of the pattern. `!(...)` is an extglob instead. */
export function isNegatedPattern(pattern: string): boolean {
  return pattern.startsWith("!") && !pattern.startsWith("!(");
}

export interface ExplicitFilesGroup {
  /** Literal `files` entries that are git-ignored or inside a git-ignored directory. */
  explicitFiles: string[];
  /** Git ignores that still apply to these `explicitFiles`. */
  remainingGitIgnores: string[];
}

/**
 * Finds literal (non-glob) `files` entries that git ignores, so they can be included anyway.
 * Git ignores nested inside such entries still apply to them, unless the entry itself is
 * a git-ignored directory. Git lists its content separately for `dir/*` patterns
 * and for directories with tracked files.
 *
 * Entries are split into groups, one glob each, so that the git ignores lifted for one entry
 * do not include files inside another entry that keeps them. Usually there is only one group.
 *
 * @param basePath - Directory that `files` and `gitIgnores` are relative to
 * @param filterIgnoredDirs - Returns the given directories that git ignores
 */
export function partitionGitIgnores(
  basePath: string,
  files: readonly string[] | undefined,
  gitIgnores: readonly string[],
  filterIgnoredDirs: (dirs: string[]) => string[],
): ExplicitFilesGroup[] {
  const literals = (files ?? [])
    .filter((pattern) => !isDynamicPattern(pattern))
    .map((pattern) => ({ pattern, path: toRelativePath(basePath, pattern) }));

  // Only directories with nested git ignores need the (slower) check of the directory itself
  const dirsWithIgnores = literals
    .map(({ path }) => path)
    .filter((path) => gitIgnores.some((ignore) => isNestedIgnore(ignore, path)));
  const ignoredDirs = new Set(dirsWithIgnores.length > 0 ? filterIgnoredDirs(dirsWithIgnores) : []);

  const groups: { explicitFiles: string[]; lifted: Set<string>; kept: Set<string> }[] = [];
  for (const { pattern, path } of literals) {
    const lifted: string[] = [];
    const kept: string[] = [];
    for (const ignore of gitIgnores) {
      const isNested = isNestedIgnore(ignore, path);
      if (isPathInside(path, ignore) || (isNested && ignoredDirs.has(path))) {
        lifted.push(ignore);
      } else if (isNested) {
        kept.push(ignore);
      }
    }
    if (lifted.length === 0) {
      continue;
    }

    let group = groups.find(
      (g) => !lifted.some((i) => g.kept.has(i)) && !kept.some((i) => g.lifted.has(i)),
    );
    if (!group) {
      group = { explicitFiles: [], lifted: new Set(), kept: new Set() };
      groups.push(group);
    }
    group.explicitFiles.push(pattern);
    lifted.forEach((ignore) => group.lifted.add(ignore));
    kept.forEach((ignore) => group.kept.add(ignore));
  }

  return groups.map(({ explicitFiles, lifted }) => ({
    explicitFiles,
    remainingGitIgnores: gitIgnores.filter((ignore) => !lifted.has(ignore)),
  }));
}

/**
 * Returns a path or glob pattern relative to `basePath`, whether it is written as relative,
 * absolute or through `../`. Uses POSIX path functions, like `tinyglobby`, because on Windows
 * backslashes in patterns are escapes rather than separators.
 */
function toRelativePath(basePath: string, path: string): string {
  const base = escapePath(nodePath.resolve(basePath).split(nodePath.sep).join("/"));
  const absolutePath = nodePath.isAbsolute(unescapePath(path))
    ? path
    : nodePath.posix.join(base, path);
  return nodePath.posix.relative(base, absolutePath);
}

/**
 * Whether `path` is the ignored entry or inside it. Git lists a symlink to a directory
 * without a trailing slash, so an ignore without one can also contain paths.
 */
function isPathInside(path: string, ignore: string): boolean {
  return `${path}/`.startsWith(ignore.endsWith("/") ? ignore : `${ignore}/`);
}

/** Whether `ignore` is strictly inside the `dir` directory. */
function isNestedIgnore(ignore: string, dir: string): boolean {
  return ignore.startsWith(`${dir}/`) && ignore !== `${dir}/`;
}

function getGlobOptions(basePath: string, files: readonly string[], ignores?: readonly string[]) {
  return {
    cwd: basePath,
    ignore: [...getAlwaysIgnores(basePath, files), ...(ignores ?? [])],
    dot: true,
    expandDirectories: true,
  };
}

/**
 * Entries excluded at any depth: `.git` (directory, or file in worktrees and submodules)
 * and OS metadata files that differ between machines.
 */
const ALWAYS_IGNORED_NAMES = [".git", ".DS_Store", "Thumbs.db"];

/**
 * Ignore patterns for {@link ALWAYS_IGNORED_NAMES} at any depth, so they are not crawled.
 * `**` does not match `../` segments, so each `../` prefix reached by `files` gets its own patterns.
 */
function getAlwaysIgnores(basePath: string, files: readonly string[]): string[] {
  const prefixes = new Set(["", ...files.map((pattern) => getParentPrefix(basePath, pattern))]);

  return [...prefixes].flatMap((prefix) =>
    ALWAYS_IGNORED_NAMES.map((name) => `${prefix}**/${name}`),
  );
}

/** Returns the `../` segments that lead from `basePath` to `pattern`, such as `../../`. */
export function getParentPrefix(basePath: string, pattern: string): string {
  return /^(?:\.\.\/)*/.exec(`${toRelativePath(basePath, pattern)}/`)?.[0] ?? "";
}

/**
 * Removes paths with any of {@link ALWAYS_IGNORED_NAMES}. {@link getAlwaysIgnores} misses
 * patterns that spell `..` in other ways, such as `@(..)` or `[.][.]`.
 */
function withoutAlwaysIgnored(paths: readonly string[]): string[] {
  return paths.filter(
    (path) => !path.split("/").some((segment) => ALWAYS_IGNORED_NAMES.includes(segment)),
  );
}

/** Strips a leading `./` prefix from a file path. */
export function normalizeFilePath(path: string): string {
  return path.startsWith("./") ? path.slice(2) : path;
}

/** Sorts an array in place by a string key derived from each element. */
export function sortBy<T>(list: T[], selector: (item: T) => string): T[] {
  return list.sort((a, b) => {
    const aKey = selector(a);
    const bKey = selector(b);
    return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
  });
}
