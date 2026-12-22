# Formulas and rules (CEL)

Formulas, validation rules, `visibleWhen` and `requiredWhen` use CEL over the row's fields by name.

- Numbers are decimals: write `1.0`, `100.0`. Mixed whole/decimal arithmetic works.
- A missing value is `null`. Arithmetic on `null` gives no result, so guard it:
  `(discount == null ? 0.0 : discount)`.
- Both branches of `cond ? a : b` must have the same type: `x == null ? 0.0 : x`, never `x == null ? null : x * 2.0`.
  A formula that can't produce a value just leaves the column empty.
- Text: `size(name) > 0`, `name.startsWith("A")`, `email.endsWith("@acme.com")`.
- Choices compare to the option value: `stage == 'Lost'`; multiple choice: `'urgent' in tags`.
- Dates: `today()`, `now()`, `daysBetween(today(), close_date)`; formulas using them are shown but not filterable.
- Helpers: `isEmpty(x)`, `round(x, 2)`.
- References: `company.id`.

Rule semantics:
- A **validation rule** must be `true` to save; write its `message` as you'd say it to the person
  ("Say why the deal was lost."), and list the `fields` it is about.
- Write rules as `!(<conditions>)`: the conditions that make a record wrong, each in parentheses, joined by
  `&&` or `||` (`(stage == "Lost") && (isEmpty(loss_reason))`). Makers can then edit them in design mode;
  any other form shows to them as a custom rule they can only remove.
- `visibleWhen` false hides the field in forms; `requiredWhen` true makes it required.

Examples:

```
!((stage == "Lost") && (isEmpty(loss_reason)))               # rule: "don't save when..."
amount * (1.0 - (discount == null ? 0.0 : discount) / 100.0)          # formula
stage == 'Lost'                                                        # visibleWhen on loss_reason
```
