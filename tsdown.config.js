import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  target: "es2022",
  // Emit `index.js` and `index.d.ts`, as `package.json` expects, not `.mjs` and `.d.mts`.
  fixedExtension: false,
  // Editors read the docs from `index.d.ts`, which keeps its comments.
  outputOptions: { comments: false },
});
