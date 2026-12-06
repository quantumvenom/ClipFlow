---
name: testing-anti-patterns
description: Never test mock behavior. Never add test-only methods to production code. Understand dependencies and keep mocks faithful to real boundaries when writing tests.
---

<!-- Adapted from obra/superpowers-skills @ cdcd624ad3fd8026deb692e565351854569798dd, reconciled with lean-testing -->

# Testing Anti-Patterns

**Precedence with `lean-testing`:** Use `lean-testing` to decide *whether* a permanent test is
justified. Once you decide to add or edit a test, apply these rules to *how* it is written.

**Core principle:** Test what the code does, not what the mocks do. Mocks are a means to isolate
true external boundaries (such as QBO or Missive HTTP APIs via `httpx.MockTransport`), not the subject of assertions.

## The Iron Laws

1. **NEVER test mock behavior**
2. **NEVER add test-only methods to production classes**
3. **NEVER mock without understanding side effects and dependencies**
4. **NEVER build partial/incomplete mocks that omit fields downstream code relies on**

## Anti-Pattern 1: Testing Mock Behavior

Do not assert that a mock was constructed, returned a canned flag, or matches a stubbed path
helper. If the test only proves that your monkeypatches return the values you just configured,
delete the assertion or unmock the component.

**Gate:** Before asserting on any mocked output or call count, ask: *"Am I testing real product
behavior, or just the wiring of my own mocks?"*

## Anti-Pattern 2: Test-Only Methods in Production Code

Do not add helper methods, reset hooks, or cleanup methods to production classes solely so tests
can call them. Keep test setup, teardown, and isolation helpers in `tests/`.

**Gate:** Before adding a method to a production class, ask: *"Is this called outside `tests/`?"*
If not, put it in a test helper.

## Anti-Pattern 3: Mocking Without Understanding Dependencies

Patching high-level internal functions "to be safe" often bypasses the real validation, cache,
or state-transition logic that the test is supposed to verify.

- Mock at the lowest true boundary (for example, `httpx.MockTransport` instead of monkeypatching
  every layer loader in a pipeline).
- Never patch a guard or predicate (such as path matching or validation) to `return_value=True`
  just to push execution past it.
- If unsure what a path depends on, run against the real implementation with an isolated
  `tmp_path` database/filesystem first, then mock only the external boundary.

## Anti-Pattern 4: Incomplete Mocks

Mocked responses from external services (QBO REST, Reports, Attachments, Missive) must mirror
the complete real response structure, including metadata fields (`Id`, `SyncToken`, `Fault`,
`QueryResponse`, `LinkedTxn`, etc.) that downstream code or validators inspect.

Partial mocks hide structural assumptions and let tests pass while real integrations fail.

## Warning Signs of Over-Mocking

- Mock/monkeypatch setup is longer than the test assertions
- Patching 3+ internal functions in the same test
- Test breaks whenever internals are refactored, even when behavior is unchanged
- Unable to explain why a real `tmp_path` fixture cannot be used instead

When you hit these signs, either test against the real components or reconsider (via
`lean-testing`) whether a direct probe/existing check is better than a brittle mock test.

## Writing Falsifiable Permanent Tests

When a permanent test *is* justified by `lean-testing`:
- Derive expectations from requirements, financial/accounting invariants, or documented
  contracts—not by copying implementation logic.
- Verify the test fails when the protected behavior is broken (or check invariants across
  generated inputs with Hypothesis for pure money/parsing/WIP code).
- Prefer real `tmp_path` SQLite/file fixtures and boundary transports over internal patches.
