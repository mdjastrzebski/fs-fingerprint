import { execFileSync, execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { beforeEach, describe, expect, test } from "vitest";

import { createRootDir } from "../../test-utils/fs.js";
import { filterGitIgnoredDirs, getGitIgnoredPaths, rebasePath } from "../git.js";

const { basePath, prepareRootDir, writePaths, writeFile } = createRootDir("git-test");

beforeEach(() => {
  prepareRootDir();
});

const PATHS_TXT = ["file1.txt", "dir/file2.txt", "dir/subdir/file3.txt"];
const PATHS_MD = ["file1.md", "dir/file2.md", "dir/subdir/file3.md"];

describe("getGitIgnoredPaths", () => {
  test("supports basic case", () => {
    writePaths(PATHS_TXT);
    writePaths(PATHS_MD);

    writeFile(".gitignore", "*.md\ndir/subdir/");
    writeFile("dir/.gitignore", "file2.txt");

    execSync("git init", {
      cwd: basePath,
    });

    const ignoredFiles = getGitIgnoredPaths(basePath);
    expect(ignoredFiles).toMatchInlineSnapshot(`
      [
        "dir/file2.md",
        "dir/file2.txt",
        "dir/subdir/",
        "file1.md",
      ]
    `);

    expect(ignoredFiles).toContain("file1.md");
    expect(ignoredFiles).toContain("dir/file2.md");
    expect(ignoredFiles).toContain("dir/file2.txt");
    expect(ignoredFiles).toContain("dir/subdir/");
    expect(ignoredFiles).not.toContain("file1.txt");

    const ignoredFilesWithOutside = getGitIgnoredPaths(basePath, { entireRepo: true });
    expect(ignoredFilesWithOutside).toEqual(ignoredFiles);
  });

  test("throws when not in git repo", () => {
    writePaths(PATHS_TXT);
    writePaths(PATHS_MD);
    writeFile(".gitignore", "*.md\ndir/subdir/");

    expect(() => getGitIgnoredPaths(basePath)).toThrowErrorMatchingInlineSnapshot(`
      [Error: Failed to get git ignored files.

      Command failed: git ls-files -z --others --ignored --exclude-per-directory=.gitignore --directory
      fatal: not a git repository (or any of the parent directories): .git
      ]
    `);

    expect(() => getGitIgnoredPaths(basePath, { entireRepo: true }))
      .toThrowErrorMatchingInlineSnapshot(`
        [Error: Failed to get git root path.

        Command failed: git rev-parse --show-cdup
        fatal: not a git repository (or any of the parent directories): .git
        ]
      `);
  });

  test("supports higher-level gitignore", () => {
    const pkgPath = "pkg/a";
    writePaths(PATHS_TXT.map((p) => path.join(pkgPath, p)));
    writePaths(PATHS_MD.map((p) => path.join(pkgPath, p)));

    writeFile(`.gitignore`, "*.md");
    execSync("git init", {
      cwd: basePath,
    });

    const packageDir = path.join(basePath, pkgPath);
    const ignoredFiles = getGitIgnoredPaths(packageDir);
    expect(ignoredFiles).toMatchInlineSnapshot(`
      [
        "dir/file2.md",
        "dir/subdir/file3.md",
        "file1.md",
      ]
    `);

    expect(ignoredFiles).toContain("file1.md");
    expect(ignoredFiles).toContain("dir/file2.md");
    expect(ignoredFiles).toContain("dir/subdir/file3.md");

    const ignoredFilesWithOutside = getGitIgnoredPaths(packageDir, { entireRepo: true });
    expect(ignoredFilesWithOutside).toEqual(ignoredFiles);
  });

  test("supports outside paths", () => {
    const nativePkg = "pkg/native";
    writePaths(PATHS_TXT.map((p) => path.join(nativePkg, p)));
    writePaths(PATHS_MD.map((p) => path.join(nativePkg, p)));
    writePaths(["root-file.md", "root-file.txt"]);
    writePaths(["pkg/js/package.json"]);

    writeFile(`.gitignore`, "*.md");
    execSync("git init", { cwd: basePath });

    const jsPkgPath = path.join(basePath, "pkg/js");
    const ignoredFiles = getGitIgnoredPaths(jsPkgPath, { entireRepo: true });
    expect(ignoredFiles).toMatchInlineSnapshot(`
      [
        "../../root-file.md",
        "../native/dir/file2.md",
        "../native/dir/subdir/file3.md",
        "../native/file1.md",
      ]
    `);

    expect(ignoredFiles).toContain("../../root-file.md");
    expect(ignoredFiles).toContain("../native/file1.md");
    expect(ignoredFiles).toContain("../native/dir/file2.md");
    expect(ignoredFiles).toContain("../native/dir/subdir/file3.md");
  });
});

describe("personal git excludes", () => {
  test("are not applied, so that results match across machines", () => {
    writePaths(["a.txt", "a.log", "pkg/b.tmp", "pkg/b.log", "tmp-dir/c.txt", "out/d.txt"]);
    writeFile(".gitignore", "*.log\nout/*");
    execSync("git init", { cwd: basePath });
    writeFile(".git/info/exclude", "*.tmp\ntmp-dir/\n");
    writeFile("global/.gitignore", "a.txt\npkg/\n");
    execFileSync("git", ["config", "core.excludesFile", path.join(basePath, "global/.gitignore")], {
      cwd: basePath,
    });

    expect(getGitIgnoredPaths(basePath)).toEqual(["a.log", "out/", "out/d.txt", "pkg/b.log"]);
    expect(getGitIgnoredPaths(path.join(basePath, "pkg"))).toEqual(["b.log"]);
    expect(filterGitIgnoredDirs(basePath, ["tmp-dir", "pkg", "out"])).toEqual(["out"]);
  });

  test.each(["core.excludesFile", "info/exclude"])(
    "do not hide repository rules for the same directory (%s)",
    (source) => {
      writePaths([".vscode/settings.json", ".vscode/x.json", ".venv/lib/a.py", "Out/b.txt"]);
      writePaths(["allow/a/c.txt", "allow/b/d.txt", "personal/e.txt"]);
      writeFile(".gitignore", ".vscode/*\n!.vscode/settings.json\nout/*\nallow/*\n!allow/a/\n");
      writeFile(".venv/.gitignore", "*");
      execSync("git init", { cwd: basePath });
      // Set in the repository config, which has to stay in effect
      execSync("git config core.ignoreCase true", { cwd: basePath });

      const dirs = [".vscode", ".venv", "Out", "allow", "personal"];
      const expected = [".vscode", ".venv", "Out"];
      expect(filterGitIgnoredDirs(basePath, dirs)).toEqual(expected);

      const personalRules = ".vscode/\n.venv/\nOut/\nallow/\npersonal/\n";
      if (source === "info/exclude") {
        writeFile(".git/info/exclude", personalRules);
      } else {
        writeFile("global-ignore", personalRules);
        execFileSync("git", ["config", source, path.join(basePath, "global-ignore")], {
          cwd: basePath,
        });
      }
      expect(filterGitIgnoredDirs(basePath, dirs)).toEqual(expected);
      expect(filterGitIgnoredDirs(path.join(basePath, ".venv"), ["."])).toEqual(["."]);
      expect(filterGitIgnoredDirs(basePath, ["personal"])).toEqual([]);
    },
  );
});

describe("getGitIgnoredPaths output size", () => {
  test("supports more than 1 MB of ignored paths", () => {
    // Git lists each ignored file, because the directory also has a file that is not ignored
    const dir = Array.from({ length: 3 }, () => "d".repeat(200)).join("/");
    const ignoredPaths = Array.from(
      { length: 1600 },
      (_, i) => `${dir}/${"f".repeat(80)}-${i}.log`,
    );
    execSync("git init", { cwd: basePath });
    execSync("git config core.longpaths true", { cwd: basePath });
    writeFile(".gitignore", "*.log");
    writePaths([`${dir}/keep.txt`, ...ignoredPaths]);

    expect(getGitIgnoredPaths(basePath)).toEqual(ignoredPaths.sort());
  });
});

describe("getGitIgnoredPaths environment", () => {
  test("ignores GIT_DIR set by git hooks", () => {
    writePaths(["pkg/a.txt", "pkg/node_modules/x.js"]);
    writeFile(".gitignore", "node_modules");
    execSync("git init", { cwd: basePath });

    const originalGitDir = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(basePath, ".git");
    try {
      const packagePath = path.join(basePath, "pkg");
      expect(getGitIgnoredPaths(packagePath)).toEqual(["node_modules/"]);
      expect(getGitIgnoredPaths(packagePath, { entireRepo: true })).toEqual(["node_modules/"]);
    } finally {
      if (originalGitDir === undefined) {
        delete process.env.GIT_DIR;
      } else {
        process.env.GIT_DIR = originalGitDir;
      }
    }
  });
});

describe("rebasePaths", () => {
  test("handles basic cases", () => {
    expect(rebasePath("file.txt", "/a/b/", "/a/b/c/")).toEqual("../file.txt");
    expect(rebasePath("file.txt", "/a/", "/a/b/c/")).toEqual("../../file.txt");
  });
});

describe("filterGitIgnoredDirs", () => {
  test("returns directories covered by git ignore rules", () => {
    writePaths(["a/1.txt", "b/2.txt", "c[1]/3.txt", "d/4.log", "e/build/5.txt"]);
    writeFile(".gitignore", "a/\nb/*\nc\\[1\\]/*\n*.log\ne/build");
    execSync("git init", { cwd: basePath });
    execSync("git add -f a/1.txt", { cwd: basePath });

    expect(filterGitIgnoredDirs(basePath, ["a", "b", "c\\[1\\]", "d", "e"])).toEqual([
      "a",
      "b",
      "c\\[1\\]",
    ]);
    expect(filterGitIgnoredDirs(basePath, ["d", "e"])).toEqual([]);
  });

  test("applies only parent rules, to directories anywhere in the repository", () => {
    writePaths(["pkg/src/1.txt", "own/2.txt", "cov/sub/3.txt", "x[1]/4.txt"]);
    writeFile(".gitignore", "x\\[1\\]/");
    writeFile("own/.gitignore", "*\n!*.js");
    writeFile("cov/.gitignore", "*\n!*.js");
    execSync("git init", { cwd: basePath });

    const dirs = [".", "..", "../../own", "../../cov", "../../cov/sub", "../../x\\[1\\]"];
    expect(filterGitIgnoredDirs(path.join(basePath, "pkg/src"), dirs)).toEqual([
      "../../cov/sub",
      "../../x\\[1\\]",
    ]);
    expect(filterGitIgnoredDirs(basePath, ["."])).toEqual([]);
  });

  test("applies rules of the directory itself only if they ignore everything", () => {
    const ignored = {
      star: "*\n",
      comments: "\uFEFF# Created by a tool\r\n\r\n* \r\n",
      anchored: "/*",
      globstar: "/**/*",
      "overridden-negation": "!*.js\n*\n*.log",
      "keep-gitignore": "*\n!.gitignore",
      "keep-placeholders": "*\r\n!/.gitignore \r\n!.gitkeep\r\n!**/.keep\r\n",
    };
    const notIgnored = {
      negation: "*\n!*.js",
      "keep-gitignore-and-sources": "*\n!.gitignore\n!*.js",
      "keep-gitignore-and-subdir": "*\n!.gitignore\n!sub/",
      "only-dirs": "*/",
      extension: "*.log",
      commented: "#*",
    };
    for (const [dir, gitIgnore] of Object.entries({ ...ignored, ...notIgnored })) {
      writePaths([`${dir}/x.js`]);
      writeFile(`${dir}/.gitignore`, gitIgnore);
    }
    // The rules of the directory take precedence over a parent `dir/*` rule
    writeFile(".gitignore", "star/*");
    execSync("git init", { cwd: basePath });

    const dirs = [...Object.keys(ignored), ...Object.keys(notIgnored)];
    expect(filterGitIgnoredDirs(basePath, dirs)).toEqual(Object.keys(ignored));
  });

  test("applies directory-only rules only if they cover files too", () => {
    const dirs = ["star", "globstar", "nested/a", "own", "both", "own-both", "whole", "any/b"];
    writePaths(dirs.map((dir) => `${dir}/sub/x.js`));
    writeFile(
      ".gitignore",
      "star/*/\nglobstar/**/\nnested/*/*/\nboth/*\nboth/*/\nwhole/\nany/**/\nany/b/",
    );
    writeFile("own/.gitignore", "*/");
    writeFile("own-both/.gitignore", "*\n*/");
    execSync("git init", { cwd: basePath });

    const ignored = ["both", "own-both", "whole", "any/b"];
    expect(filterGitIgnoredDirs(basePath, dirs)).toEqual(ignored);
  });

  test("skips directories where a negated rule re-includes a subdirectory", () => {
    writePaths([
      "allow/a/1.txt",
      "allow/b/2.txt",
      "own/a/3.txt",
      "file/.gitkeep",
      "file/sub/4.txt",
    ]);
    writePaths(["whole/sub/5.txt"]);
    writeFile(
      ".gitignore",
      "allow/*\n!allow/a/\nown/*\nfile/*\n!file/.gitkeep\nwhole/\n!whole/sub/",
    );
    // The rules of a subdirectory do not matter for the subdirectory itself
    writeFile("allow/a/.gitignore", "*");
    writeFile("file/sub/.gitignore", "!*");
    writeFile("own/.gitignore", "!a/");
    execSync("git init", { cwd: basePath });

    const dirs = ["allow", "own", "file", "whole"];
    expect(filterGitIgnoredDirs(basePath, dirs)).toEqual(["file", "whole"]);
  });

  test("follows `../` through the parents of a symlinked directory as written", () => {
    writePaths(["repo/a/b/pkg/1.txt", "repo/c/2.txt", "repo/a/b/c/3.txt"]);
    writeFile("repo/.gitignore", "/c/");
    execSync("git init", { cwd: path.join(basePath, "repo") });

    const target = path.join(basePath, "repo/a/b/pkg");
    const insideLink = path.join(basePath, "repo/link");
    fs.symlinkSync(target, insideLink, "junction");
    expect(filterGitIgnoredDirs(insideLink, ["..", "../c"])).toEqual(["../c"]);

    const outsideLink = path.join(basePath, "link");
    fs.symlinkSync(target, outsideLink, "junction");
    expect(filterGitIgnoredDirs(outsideLink, ["..", "../repo/c"])).toEqual(["../repo/c"]);
  });

  test("throws when not in a git repo", () => {
    writePaths(["a/1.txt"]);

    expect(() => filterGitIgnoredDirs(basePath, ["a"])).toThrowError(
      /Failed to check git ignored directories./,
    );
  });
});
