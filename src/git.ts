import { execFileSync } from "node:child_process";
import * as nodePath from "node:path";
import { escapePath } from "tinyglobby";

export interface GetGitIgnoredPathsOptions {
  entireRepo?: boolean;
}

/**
 * Returns sorted glob patterns for files ignored by git.
 * Uses `git ls-files` to discover ignored paths.
 *
 * @param basePath - Directory to resolve paths against
 * @param options - Set `entireRepo: true` to scan from the git root and rebase paths
 */
export function getGitIgnoredPaths(
  basePath: string,
  { entireRepo }: GetGitIgnoredPathsOptions = {},
): string[] {
  const cwd = entireRepo ? getGitRootPath(basePath) : nodePath.resolve(basePath);

  try {
    const output = execFileSync(
      "git",
      ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );

    let result = output.split("\0").filter(Boolean);
    if (entireRepo) {
      result = result.map((filePath) => rebasePath(filePath, cwd, basePath));
    }
    result = result.map((filePath) => escapePath(filePath));

    return result.sort();
  } catch (error) {
    const message = (error as Error)?.message || "Unknown error";
    throw new Error(`Failed to get git ignored files.\n\n${message}`, {
      cause: error,
    });
  }
}

/**
 * Returns the given directories that git ignore rules cover, including directories whose
 * whole content is matched (`dir/*`) and directories that contain tracked files.
 *
 * @param basePath - Directory to resolve paths against
 * @param dirs - Literal directory paths, with glob characters escaped
 */
export function filterGitIgnoredDirs(basePath: string, dirs: readonly string[]): string[] {
  // The trailing slash makes git match `dir/*` patterns against the directory itself
  const dirsByGitPath = new Map(dirs.map((dir) => [`${unescapePath(dir)}/`, dir]));

  try {
    // `--no-index` applies the ignore rules even if the directory contains tracked files
    const output = execFileSync("git", ["check-ignore", "--no-index", "--stdin", "-z"], {
      cwd: basePath,
      encoding: "utf8",
      input: [...dirsByGitPath.keys()].join("\0"),
      stdio: ["pipe", "pipe", "pipe"],
    });

    return output.split("\0").flatMap((gitPath) => dirsByGitPath.get(gitPath) ?? []);
  } catch (error) {
    // Exit code 1 means that none of the paths are ignored
    if ((error as { status?: number | null } | undefined)?.status === 1) {
      return [];
    }

    const message = (error as Error)?.message || "Unknown error";
    throw new Error(`Failed to check git ignored directories.\n\n${message}`, {
      cause: error,
    });
  }
}

/**
 * Whether git ignore rules cover the `dirPath` directory itself, including `dir/*` patterns
 * and directories that contain tracked files. The repository root is never ignored, and
 * neither is a directory that only has ignore rules of its own.
 */
export function isGitIgnoredDir(dirPath: string): boolean {
  const [rootPath = "", prefix = ""] = execFileSync(
    "git",
    ["rev-parse", "--show-toplevel", "--show-prefix"],
    { cwd: dirPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).split("\n");
  if (prefix === "") {
    return false;
  }

  try {
    // Outputs the source file, line number, pattern, and path of the matching rule
    const [source = "", , pattern = ""] = execFileSync(
      "git",
      ["check-ignore", "--no-index", "--verbose", "--stdin", "-z"],
      { cwd: rootPath, encoding: "utf8", input: prefix, stdio: ["pipe", "pipe", "pipe"] },
    ).split("\0");

    // `--verbose` also reports negated patterns. A `.gitignore` inside the directory can
    // match its empty child name, but git does not apply it to the directory itself.
    return !pattern.startsWith("!") && !source.startsWith(prefix);
  } catch (error) {
    // Exit code 1 means that no pattern matches
    if ((error as { status?: number | null } | undefined)?.status === 1) {
      return false;
    }

    throw error;
  }
}

/** Reverts `escapePath` from tinyglobby. */
export function unescapePath(path: string): string {
  return path.replace(/\\(?=[()[\]{}!*+?@|])/g, "");
}

function getGitRootPath(path: string): string {
  try {
    const output = execFileSync("git", ["rev-parse", "--show-cdup"], {
      cwd: path,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

    return output ? nodePath.join(path, output) : path;
  } catch (error) {
    const message = (error as Error)?.message || "Unknown error";
    throw new Error(`Failed to get git root path.\n\n${message}`, {
      cause: error,
    });
  }
}

/**
 * Rebases a file path from one base directory to another, preserving trailing slashes.
 */
export function rebasePath(path: string, fromBase: string, toBase: string): string {
  const rebasedPath = nodePath
    .relative(toBase, nodePath.join(fromBase, path))
    .split(nodePath.sep)
    .join("/");
  if (path.endsWith("/") && !rebasedPath.endsWith("/")) {
    return `${rebasedPath}/`;
  }

  return rebasedPath;
}
