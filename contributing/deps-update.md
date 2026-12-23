# Dependency updates

## Structural groups

| Group      | Packages     | Risk   | Notes                                               |
| ---------- | ------------ | ------ | --------------------------------------------------- |
| TypeScript | `typescript` | medium | Check that the generated `dist/index.d.ts` is equal |

## Maintenance

Default delivery is draft PRs.

| Group       | Separate PR from | Additional checks                                       |
| ----------- | ---------------- | ------------------------------------------------------- |
| TypeScript  | major            | Compare `dist/` before and after `bun run build`        |
| `tsdown`    | never            | Compare `dist/` before and after `bun run build`        |
| `tinybench` | never            | Run `node --run bench` (the Benchmark workflow uses it) |

## Caps

| Package       | Cap   | Reason                                                                       | End condition                      |
| ------------- | ----- | ---------------------------------------------------------------------------- | ---------------------------------- |
| `@types/node` | `^24` | `engines.node` is `>=22.12`; newer types describe APIs that older Node lacks | `engines.node` is raised to `>=26` |
