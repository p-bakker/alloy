# Formatting

Alloy uses intrinsic formatting elements such as `<group>`, `<indent>`, and line breaks to describe layout in the AlloyNode tree. The direct printer walks that tree and applies Prettier-compatible layout semantics without exposing a separate document IR.

Format options ([`printWidth`, `tabWidth`, `useTabs`](api/types/CommonFormatOptions.md)) are set on [`<Output>`](api/components/Output.md) and overridable per [`<SourceFile>`](api/components/SourceFile.md).

## Intrinsic Formatting Elements

### Line Breaks

| Element   | Alias             | Behavior                                                                                         |
| --------- | ----------------- | ------------------------------------------------------------------------------------------------ |
| `<hbr />` | `<hardline />`    | Always breaks. Forces all parent groups to break.                                                |
| `<sbr />` | `<softline />`    | Breaks if group is broken, otherwise nothing.                                                    |
| `<br />`  | `<line />`        | Breaks if group is broken, otherwise a space.                                                    |
| `<lbr />` | `<literalline />` | Always breaks, resets indentation, preserves trailing whitespace. Forces parent groups to break. |

### Groups

`<group>` tries to fit children on one line. If it exceeds `printWidth`, all line breaks in the group break. Groups nest — outermost breaks first.

```tsx
<group>
  {"foo,"}
  <br />
  {"bar,"}
  <br />
  {"baz"}
</group>
// Fits: "foo, bar, baz"
// Doesn't fit: each on its own line
```

A group breaks if it contains `<hbr />`, `<lbr />`, `<breakParent />`, or has `shouldBreak`.

- **`id`** — names the group for `<ifBreak>` / `<indentIfBreak>`.
- **`max`** — caps the group's own flat width below `printWidth` (see below).
- **`<breakParent />`** — forces all parent groups to break.

#### Per-construct widths with `max`

`printWidth` is a budget for the _line_, so whether a group fits depends on where on that line it starts. `max` is a budget for the _group_: its children are measured in their flat form against `max`, wherever the group appears. A group prints flat only when it passes both checks.

```tsx
<group max={20}>
  {"[1, 2, 3,"}
  <br />
  {"4, 5, 6]"}
</group>
// Flat form is 18 columns, so `max` never breaks it: printWidth alone decides.
```

Reach for it when a layout rule is stated per construct rather than per line — a style that caps argument lists, collection literals or call chains below the file's print width.

- A group past `max` breaks **even if it would have fit** the current line.
- A group within `max` still breaks when it does not fit the line, so `max` never pushes a line past `printWidth`. A `max` above `printWidth` changes nothing.
- A group whose flat form contains a group past its own `max` is past `max` too: the flat form has to be flat all the way down.

Everything else about `<group>` still applies: `shouldBreak`, a contained hard line and `<breakParent />` force a break regardless of `max`, and `id` publishes the outcome to `<ifBreak>` / `<indentIfBreak>` as usual.

### Indentation

- **`<indent>`** — increases indent level. Takes effect at the next line break within.
- **`<dedent>`** — decreases indent level (each `<align>` counts as one level).
- **`<dedentToRoot />`** — resets to the level marked by `<markAsRoot>`.
- **`<markAsRoot>`** — marks current indentation as root for `<dedentToRoot>` and `<lbr />`.
- **`<align width={n}>`** — increases indentation by a fixed number of spaces. Trailing alignments remain spaces when `useTabs` is enabled.

### Conditional Formatting

- **`<ifBreak>`** — if `groupId` is omitted, responds to the nearest enclosing group; if specified, targets a named group. `flatContents` for the non-broken case.
- **`<indentIfBreak groupId="id">`** — indents if the group is broken. `negate` reverses. `groupId` required.

### Choosing between layouts with `<layoutChoice>`

A group decides on its own whether its flat form fits. Some layouts need a comparison instead: lay the same content out in two or three ways and keep one based on how they came out. Examples are "put the value of an assignment on the next line, but only if it then fits on one line", or "keep `foo(a, () => {` on one line and let only the last argument break".

A `<layoutChoice>`, a _choice_ for short, wraps content that is rendered once, and lists `alternatives`. Each alternative forces some groups inside the choice, named by their `id`, to a mode. A `rule` then picks one alternative from trial layouts.

```tsx
const eq = Symbol();
<>
  {"let x"}
  <layoutChoice
    alternatives={[{ [eq]: "flat" }, { [eq]: "break" }]}
    rule={(layout) => {
      const sameLine = layout(0);
      if (sameLine.lines === 1 && sameLine.fits) return 0;
      const nextLine = layout(1);
      return nextLine.lines === 2 && nextLine.fits ? 1 : 0;
    }}
  >
    {" ="}
    <group id={eq}>
      <indent>
        <line />
      </indent>
    </group>
    <indentIfBreak groupId={eq}>{value}</indentIfBreak>
  </layoutChoice>
  {";"}
</>;
// let x = f(a, b);
// let x =
//     some_function(argument_one, argument_two);
// let x = some_function(
//     argument_one,
//     argument_two_that_is_long,
// );
```

**Alternatives.** Groups an alternative doesn't name lay out as usual.

- **`"break"`** prints the group as if it had `shouldBreak`.
- **`"flat"`** prints the group flat, even if it contains a hard line. The alternative is then **not viable** if a line break still gets printed inside the group. The exception is a line break inside a group that the same alternative sets to `"break"`. Such a group is an _opening_, and it is how a call hugs its last argument:

  ```tsx
  <layoutChoice
    alternatives={[
      { [args]: "flat" }, //                 foo(a, b)
      { [args]: "flat", [last]: "break" }, // foo(a, () => {⏎…⏎})
      { [args]: "break" }, //                foo(⏎  a,⏎  () => {…},⏎)
    ]}
  >
    {"foo"}
    <group id={args}>
      {"("}
      <indentIfBreak groupId={args}>
        <softline />
        {"a,"}
        <line />
        <group id={last}>{arrowFunction}</group>
      </indentIfBreak>
      <softline />
      {")"}
    </group>
  </layoutChoice>
  ```

  If the first argument were the arrow function, its line breaks would sit outside the opening, so the second alternative would not be viable.

- An alternative may only name groups inside its own choice, and a group may only be named by one choice: the innermost choice around it.
- **To let content you don't own open up, wrap it in a group of your own** and set that group to `"break"`. A group with no line breaks of its own prints the same in either mode, so setting it to `"break"` only makes it an opening. This is how a choice lets a component break whose groups belong to the component, or to a choice inside it. A method chain keeps its links on one line and lets only the last call's arguments break:

  ```tsx
  <layoutChoice
    alternatives={[
      { [links]: "flat" }, //                  a.b().c(x)
      { [links]: "flat", [last]: "break" }, // a.b().c(⏎  x,⏎)
      { [links]: "break" }, //                 a⏎  .b()⏎  .c(x)
    ]}
  >
    <group id={links}>
      {"a"}
      <indentIfBreak groupId={links}>
        <softline />
        {".b()"}
        <softline />
        {"."}
        <group id={last}>
          <Call name="c" args={["x"]} />
        </group>
      </indentIfBreak>
    </group>
  </layoutChoice>
  ```

  `<Call>` lays out its own arguments, and may make its own choice about them; the chain only says that they may break.

**Rules.** A rule is a function `(layout, position) => index`. `layout(i)` lays out alternative `i` at the position where the choice is printed, the first time it is asked for. It returns:

| property         | meaning                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `viable`         | No `"flat"` group printed a line break outside its openings.                                                                                                        |
| `fits`           | Every line fits `printWidth`. The last line is counted together with the text after the choice up to the next possible line break.                                  |
| `firstLineFits`  | The first line fits (with the text after the choice, when the choice is one line).                                                                                  |
| `lines`          | Number of lines.                                                                                                                                                    |
| `firstLineWidth` | Width of the first line from where the choice starts. A width cap on part of a line is a comparison with this, when the choice starts where the capped part starts. |
| `lastLineWidth`  | Width of the last line from the start of the line.                                                                                                                  |
| `firstLineEnd`   | Last non-blank character of the first line.                                                                                                                         |
| `text`           | The text printed, from where the choice starts.                                                                                                                     |
| `lineTexts`      | `text` split into its lines: the first from where the choice starts, the others with their indentation.                                                             |

`position` gives `count` (the number of alternatives), `column`, `indent` and `printWidth`. A rule must be a pure function of what it reads, because layouts are cached. The default rule, `firstFits`, is Prettier's `conditionalGroup`: the first viable alternative whose first line fits, otherwise the last.

**How a choice fits in with the rest of the layout:**

- **Before a choice is printed**, anything that measures it sees its first alternative. Examples are an enclosing group's flat check, or a group before it that measures up to the next possible line break. List the most compact alternative first.
- **The rule runs only when the choice is reached in break mode.** In flat mode, an enclosing group has already measured the choice as one line. The choice then takes the first viable alternative that adds no line break outside its openings, falling back to the first viable one.
- **Hard lines break enclosing groups as usual.** A hard line inside a choice still breaks every group around it, the choice's ancestors included. Only a `"flat"` override keeps a group flat.
- **`<ifBreak>` / `<indentIfBreak>` see the chosen modes.** Readers keyed on a group an alternative sets, inside or after the choice, see the mode of the alternative that was chosen. This is how tokens that belong to one alternative are printed, for example braces that wrap a body only when it moves to its own line. Line breaks that depend on the choice belong in the overridden group (`<line />`, `<softline />`), not in an `<ifBreak>`: a hard line in either branch of an `<ifBreak>` breaks the enclosing groups whichever branch prints.
- **`max`** measures a group as written: overrides don't apply inside the measurement.

**Cost.** Content without a `<layoutChoice>` prints as before, at no extra cost. A choice lays out only the alternatives its rule asks for, each once per position. A position is the indentation, the start column and the width of the text that follows. A cached layout is replayed rather than printed again. Choices nested inside each other are therefore not exponential: in the worst case, a choice nested `d` levels deep is laid out once per indentation its ancestors can give it, which makes the total quadratic in `d`. Set `ALLOY_TRACE=print` to log, per printed file, how many trial layouts the choices took and how many were reused.

### Fill

`<fill>` wraps like text — breaks before items that exceed `printWidth`, not all-or-nothing. Children must alternate content and line breaks.

### Line Suffixes

- **`<lineSuffix>`** — buffers content, flushes at end of line. For trailing comments.
- **`<lineSuffixBoundary />`** — flushes the `<lineSuffix>` buffer explicitly.

## The [`code`](api/functions/code.md) Template Tag

Preserves line structure and auto-detects indentation:

```ts
const result = code`
  function foo() {
    return ${expr};
  }
`;
```

- Line breaks → `<hbr />`. Indentation increases → `<indent>`. Expressions interpolated as [`Children`](api/types/Children.md). Leading/trailing blank lines trimmed.

## The [`text`](api/functions/text.md) Template Tag

Collapses whitespace like JSX — newlines become spaces, leading/trailing whitespace trimmed.

## Layout Components

- [**`<Indent>`**](api/components/Indent.md) — wraps `<indent>` with a line break before content (default: hardline) and optional `trailingBreak`. Configure with `line`, `softline`, `hardline`, or `nobreak`.
- [**`<Block>`**](api/components/Block.md) — indented block with opener/closer (default `{}`). Omits block if empty. Supports inline mode.
- [**`<List>`**](api/components/List.md) — children with joiners. Supports `comma`, `semicolon`, `hardline`, `softline`, `space`, custom `joiner`/`ender`.
- [**`<StatementList>`**](api/components/StatementList.md) — statements with line breaks between them.
- [**`<Prose>`**](api/components/Prose.md) — fill-mode line breaking for text.

## Content Slots

[`createContentSlot()`](api/functions/createContentSlot.md) creates a reactive slot tracking whether it has content. Enables components like [`<Block>`](api/components/Block.md) and [`<List>`](api/components/List.md) to handle semantically empty children — lists skip separators, blocks collapse.

```tsx
const MySlot = createContentSlot();
<MySlot>{/* children */}</MySlot>

MySlot.isEmpty;       // boolean getter
MySlot.hasContent;    // boolean getter
<MySlot.WhenEmpty>fallback</MySlot.WhenEmpty>
<MySlot.WhenHasContent>has stuff</MySlot.WhenHasContent>
```
