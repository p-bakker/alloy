---
changeKind: feature
packages:
  - "@alloy-js/core"
---

Add `listItems()` for components that place their own separators between items. It collects children like `childrenArray()`, except that a `<For>` or `<List>` child without separator props contributes the items it renders. A component can then punctuate every item and decide by an item's kind, its index or the number of items, whether the items come from literal children or from loops.
