# ClipFlow Agent Guidelines

## UI

- Follow the [light-grey visual system](.agents/skills/light-grey-computational-minimalism/SKILL.md) and [decision-ready UI guidance](.agents/skills/decision-ready-ui/SKILL.md). Show live capture state, actual playback devices, save destination, and configured shortcuts alongside accessible technical definitions.
- [Repository invariants](src/repoInvariants.test.ts) enforce the warm base, font stack, reduced motion, and dotted glossary. Frontend styles and source exclude pure black, gradients, glass blur, and saturated accent colors covered by the test.

## Testing

- Use [lean testing](.agents/skills/lean-testing/SKILL.md) to pick the smallest check that addresses the risk. Reuse existing coverage where sufficient and name the regression or invariant when adding a permanent test.
- Follow [testing anti-patterns](.agents/skills/testing-anti-patterns/SKILL.md). Exercise real behavior and confine faithful mocks to external boundaries. The invariant suite checks frontend and Rust production sources for test-only methods and verifies local links in this guide.

## Checks

Run from the repository root:

```sh
npm run typecheck
npm test
npm run build
```

Run `cargo test` from [the Tauri crate](src-tauri/Cargo.toml).
