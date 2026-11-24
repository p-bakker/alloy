---
changeKind: fix
packages:
  - "@alloy-js/core"
---

`<List>` now punctuates the items of a `<For>` or `<List>` among its children one by one, instead of treating the loop as a single item. This fixes `<StatementList>` dropping every semicolon but the last, Java's `<EnumMemberList>` emitting members without commas, and Markdown's `<Section>` joining paragraphs with a single newline.

A `<For>` or `<List>` that sets any separator prop (`joiner`, `comma`, `hardline`, `ender`, …) keeps its own layout and is still one item.

Upgrade note: output changes wherever a `<For>` without separator props sits inside a list with a non-default joiner. If you worked around the bug by writing the separator into each item, remove it, or you will get it twice:

```tsx
<List comma space>
  <For each={["a", "b"]}>{(x) => <>{x},</>}</For>
</List>
// before: "a,\nb,"   after: "a,, b,"
```

The same applies to a nested `<List>` without separator props: its items now take the outer list's separator.
