---
changeKind: feature
packages:
  - "@alloy-js/core"
---

Add a `<layoutChoice>` intrinsic for picking between layouts of the same content. Its children are rendered once; each alternative forces some groups inside it, named by their `id`, to print `"flat"` or `"break"`, and a `rule` picks an alternative from trial layouts of them (line count, line widths, whether they fit). This covers layouts a group can't express on its own, such as moving an assignment's value to the next line only when it then fits on one line, or keeping `foo(a, () => {` on one line while only the last argument breaks. The default rule, `firstFits`, is Prettier's `conditionalGroup`. Layouts are cached per position, so nested choices stay polynomial; content without a `<layoutChoice>` prints as before.
