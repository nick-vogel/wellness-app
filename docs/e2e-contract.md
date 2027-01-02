# The browser specs' independence contract

Any spec file in `apps/cms/tests/e2e`, and any single `-g` test, passes on its
own, in any order, and twice in a row on one database. That holds because every
spec follows four rules. The gate scripts in `apps/cms/tests/e2e/gates` only
sample orderings.

1. **Self-provision.** A spec creates or resets, through the app's real
   surfaces, every piece of state it asserts on. It may assume the seed of
   `global-setup.ts` and nothing else. The four collections a member owns
   (`users`, `member-days`, `check-offs`, `session-logs`) are reset as that
   member.
2. **Own your fixtures only.** A spec deletes or clears only what it created,
   and its fixtures carry a name prefix of their own. A spec that edits a seeded
   document puts it back in `try/finally` or `test.afterAll`.
3. **Scope your assertions.** No assertion speaks for a whole list that the spec
   does not own ("no other row has chips", "exactly N items"), unless the spec
   reset that list first.
4. **Idempotent provisioning, in dependency order.** `Foods.name` and
   `Dinners.name` are unique, so provision by delete-by-name-then-create, or
   find-then-reuse. Reference guards fix the teardown order: the member's day,
   then `meal-day-templates`, combo foods, component foods, dinners; and
   `session-logs`, then `week-programs`, `workout-day-templates`, `exercises`.

Two seams go around HTTP, and there is no third: `helpers/auth.ts` writes an
enrollment link, because no route makes one, and the gates read the database
between runs.
