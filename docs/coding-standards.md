# wellness coding standards

The rules a change is reviewed against. `/code-review` reads this file as the Standards axis.

## 1. A comment earns its place only by carrying information the code cannot

Write the comment that says **why**: the constraint that forced this shape, the upstream bug being
worked around, the ordering that looks arbitrary and is not, the thing a later reader would
otherwise "fix". Name the version, the ticket, or the observed behaviour that makes it checkable.

Delete every other kind on sight:

- A restatement of the line below it. The code is the source of truth for what it does.
- A section banner, a divider, or a label standing in for a function name.
- Commented-out code. Git holds it.
- A history note, a changelog entry, or a description of what the diff changed. The commit holds it.
- A `TODO` with no owner and no ticket. Open the issue, or drop the line.
- A JSDoc block whose every tag repeats a type the signature already declares.

A comment describing behaviour that has since changed is worse than no comment, because it is
believed. Update it in the commit that moves the code, or delete it in the same commit.

## 2. Tests state a rule, and a test that states no rule is deleted

**Every test asserts one rule from its issue or spec, expressed as a fact about what the unit
returns or renders.** Its name says which rule. `a draft message is excluded from the anonymous read
rule` is a test name. `cachedQueries test 3` is not.

**A test that no longer states a rule is deleted in the same commit that made it meaningless.**
Delete on sight:

- A test asserting on something no rule cares about, such as key order, an exact class string, or
  the order of Payload calls.
- A test that passes whatever the implementation does, including a test whose only assertion is that
  a call did not throw.
- A scaffolding or exploration test written to watch a value during development. It goes before the
  commit lands.
- A duplicate that covers a rule an existing test already covers. One rule, one test.
- A test kept alive with a mock so specific that it asserts the implementation rather than the rule.
  Rewrite it against the returned value, or delete it.

**A duplicate goes only when no wrong code passes the tests that stay.** For every test, table row
and assertion you remove, look for an answer that it rejects and all the others accept. Two places
hide one:

- The tests that stay share a value. List every value they have in common, the ones inside their
  helpers and constants included, and hard-code each in the code in turn. Code that works for that
  value alone passes them all.
- The assertion you remove is the stricter one. It looks at the value itself, and the others only at
  what the value does.

Write that wrong code and run the tests that stay. When they are green, the test was the only guard of
its rule: keep it, or move its assertion into a test that stays.

**A reviewer who cannot name the rule a test defends should call for its deletion.** The burden is on
the test to justify itself.

**A test builds only its input, and observes only real output.** A **self-fulfilling** test
constructs the very value it then asserts on, so it passes no matter what the code does. The
correction is to pull every asserted string out of the real output: the rendered DOM of the real
component, the value the real function returned. The same trap catches a test that asserts on a
query's shape rather than on which documents that query admits; read a query against document
fixtures instead.

**Every failure found in a live environment becomes a test case before it is fixed.** This is the one
way the suite is allowed to grow.

**A test states its own limits.** Where the suite that CI runs cannot observe the real behaviour, say
so in the file rather than letting a weaker assertion read as proof. Two things are outside it here.
The unit and integration configs in `apps/cms` set `environment: 'node'` (`vitest.unit.config.mts`,
`vitest.config.mts`), so neither kind of test renders a component in a browser-like DOM. And
the Playwright e2e suite is a **local gate that CI does not run**, so a green pull request never
proves a browser-level claim. A test touching either states what it does not cover and names the
human step that does: `pnpm test:e2e` in `apps/cms`, run here before the pull request opens.

## 3. Leave the code better than you found it

**Every change carries the cleanup its own path exposes.** Opening a file to add a feature is when
the stale comment, the third copy of a list, the dead fallback and the identity `map` are cheapest to
remove, because you already hold the context that says they are safe to touch.

The bound is the path you are on. A cleanup on a line the change already touches, or on the module it
already reads, belongs in the same commit. A cleanup two modules away belongs in an issue, so the
diff under review stays about one thing.

**A reviewer names the cleanups the change walked past**, and a walked-past cleanup is a finding like
any other.

## 4. A message says what happened

**A write and the reload after it fail apart.** Once the server has answered the write, it is done, and
nothing later in the handler may say or suggest that it failed. Give the reload a `catch` of its own,
and show its error where the list shows its own errors, not on the row or the box the write came from.
A single `try` around both is the usual fault: a workout is stored, the reload fails, and the form
says "Something went wrong." Split it in every handler the change touches, the one that was already
there included.
