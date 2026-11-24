---
changeKind: fix
packages:
  - "@alloy-js/core"
---

`childrenArray()` and `children()` no longer call a child that is a function and also refkeyable, such as a callable type reference. It stays whole and renders as a reference, as it already did when inserted directly. Collecting it inside `<List>` used to call it as if it were an `{expression}`.
