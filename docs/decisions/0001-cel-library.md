# 0001 — CEL library

Status: accepted · 2026-12-10 · closes the CEL half of D30

## Decision

Use [`@marcbachmann/cel-js`](https://github.com/marcbachmann/cel-js) (MIT, zero dependencies) for every CEL
evaluation, in the browser and on the server, wrapped by `@sharablework/expressions`.

## Why

- One library runs unchanged in the browser and in Node, which §5.5 requires.
- It has a typed `Environment` with `check()`, so definitions are type-checked against the table schema at
  validation time, with source ranges for error messages.
- It covers the CEL standard library, macros (`exists`, `all`, `map`, `filter`), timestamps and durations, and the
  string methods (`lowerAscii`, `trim`, …) we need.
- It is fast (roughly 10× the older `cel-js`) and has no dependencies, which keeps the browser bundle small.

## How the semantic contract (§5.5) is met

The library is strict where the contract is lenient, so `@sharablework/expressions` adds:

| Contract rule | How |
|---|---|
| Every field can be `null` | Checking uses typed variables plus registered `T == null` / `null == T` overloads (which also provide `!=`). Evaluation uses a separate environment where variables are `dyn`, because typed variables reject `null` values. |
| Errors are never thrown to the user | `evaluateIn(context, …)` maps errors: validation → invalid, `visibleWhen`/`requiredWhen` → false, formula/default → `null`, policy → true. |
| Numbers are `double` | Field values are passed as JS numbers (doubles). Overloads for `double ∘ int` and `int ∘ double` (`+ - * /`) are registered so that `amount * 2` type-checks; integer results are returned as numbers. |
| `today()`, `now()`, `daysBetween`, `isEmpty`, `round` | Registered functions; `today()` uses the workspace time zone. |
| Volatile formulas | Found by walking the parsed AST for `today()`/`now()` calls. |

The mixed-number overloads are an addition to the standard library. They are operators rather than functions, and
they only make valid-looking arithmetic work; they never change the result of an expression that standard CEL
accepts.

## Conformance

`packages/expressions/conformance/{cel,liquid}.json` hold the cases. `pnpm test` runs them on Node. Running the same
suite in a browser build is still to do (tracked in the README's "Known gaps").
