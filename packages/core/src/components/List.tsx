import { isRef, reactiveReadArray, toRaw } from "@vue/reactivity";

import { splitProps } from "../props-combinators.js";
import type { Context } from "../reactivity.js";
import { getContext, memo, onCleanup, root, untrack } from "../reactivity.js";
import { isRefkeyable } from "../refkey.js";
import { setBuiltInContext } from "../render/node-context.js";
import { AlloyNode, FRAGMENT_NODE } from "../render/node.js";
import type { Children } from "../runtime/component.js";
import {
  _isIntrinsicCreator,
  isComponentCreator,
} from "../runtime/component.js";
import type { ChildrenOptions } from "../utils.js";
import type { ForProps } from "./For.jsx";
import { For } from "./For.jsx";

export interface BaseListProps {
  /** Text to place between each element */
  joiner?: Children;

  /** Place a comma between each element */
  comma?: boolean;

  /** Place a semicolon between each element */
  semicolon?: boolean;

  /** Place a regular line (`<br />`) between each element */
  line?: boolean;

  /** Place a softline (`<sbr />`) between each element */
  softline?: boolean;

  /** Place a hardline (`<hbr />`) between each element */
  hardline?: boolean;

  /** Place two hardlines between each element */
  doubleHardline?: boolean;

  /** Place a literal line (`<lbr />`) between each element */
  literalline?: boolean;

  /** Place a space between each element */
  space?: boolean;

  /**
   * Text to place at the end of the list when there is at least one item. If
   * set to true, the joiner is used.
   **/
  ender?: Children;

  /**
   * Place the join punctuation at the end, without a line break. The punctuation
   * is emitted unconditionally in flat and broken modes.
   *
   * To add trailing punctuation only in broken mode, use `ender` with `<ifBreak>`
   * inside a `<group>` with a non-hardline joiner (e.g. `line`):
   *
   * ```tsx
   * <group>
   *   <List comma line ender={<ifBreak>,</ifBreak>}>...</List>
   * </group>
   * ```
   */
  enderPunctuation?: boolean;
}

export interface ListProps extends BaseListProps {
  children?: Children;
}

/**
 * Create a list of children with text between each child. The text to join with
 * is specified by providing either `joiner` children, or providing boolean
 * props for the punctuation and line breaks. The default joiner is no
 * punctuation and a hard break. The `ender` prop can provide text to place at
 * the end of the list when there is at least one child.
 *
 * A `<For>` or `<List>` child that sets no separator prop contributes its items
 * to this list, so each of them is punctuated:
 *
 * ```tsx
 * <List comma space>
 *   {"first"}
 *   <For each={["second", "third"]}>{(item) => item}</For>
 * </List>
 * // first, second, third
 * ```
 *
 * One that sets a separator prop keeps its own layout and is a single item.
 */
export function List(props: ListProps) {
  const [rest, forProps] = splitProps(props, ["children"]);
  const items = listItems(() => rest.children, { preserveFragments: true });
  return (
    <For each={items} {...forProps} skipFalsy>
      {(child) => child}
    </For>
  );
}

/**
 * The props through which a `<For>` or `<List>` lays out its own items. Typed
 * as a total map so that a prop added to {@link BaseListProps} does not compile
 * until it is classified here.
 */
const separatorProps: Record<keyof BaseListProps, true> = {
  joiner: true,
  comma: true,
  semicolon: true,
  line: true,
  softline: true,
  hardline: true,
  doubleHardline: true,
  literalline: true,
  space: true,
  ender: true,
  enderPunctuation: true,
};

function setsSeparators(props: BaseListProps): boolean {
  for (const key in separatorProps) {
    const value = props[key as keyof BaseListProps];
    if (value !== undefined && value !== false) return true;
  }
  return false;
}

/**
 * A part of the children whose items can change on their own: a `<For>`, whose
 * `each` can change, or an `{expression}`, whose value can. Each keeps its items
 * in its own memo, so a change recomputes only that part and never re-reads
 * the children, which would create new component creators for every sibling.
 */
class Segment {
  constructor(readonly items: () => Part[]) {}
}
type Part = Children | Segment;

/**
 * Returns a memo of the items of a list, given its children: the values a
 * component places separators between.
 *
 * Children are collected as by {@link childrenArray}, with one addition: a
 * `<For>` or `<List>` child that sets none of the separator props of
 * {@link BaseListProps} contributes the items it would render instead of being
 * a single item. A `<For>` contributes its callback's result for each element
 * of `each`, the same values `{each.map(callback)}` would give in its place. A
 * `<List>` contributes its own items. This applies recursively, so a loop whose
 * callback returns a loop contributes the inner items.
 *
 * A `<For>` or `<List>` that sets a separator prop lays out its own items and
 * stays a single item. Any other component is a single item, including one that
 * renders a `<For>`, because its items are only known once it renders.
 *
 * An `{expression}` child is one item, and stays reactive in place, unless its
 * value is a `<For>` or `<List>` to spread, or, without `preserveFragments`, an
 * array, whose elements are then the items.
 *
 * `undefined`, `null` and booleans are not items.
 *
 * Call this in the component that renders the items, inside the context they
 * render in: the `<For>` callbacks run when the items are collected.
 *
 * Use it in a component that places its own separators, where you would
 * otherwise collect `props.children` yourself. Seeing every item lets the
 * component decide by an item's kind, its index or the number of items, for
 * example a trailing comma that depends on what the last item is or on there
 * being only one, wherever the items come from.
 *
 * @example
 *
 * ```tsx
 * function ParameterList(props: { children: Children }) {
 *   const items = listItems(() => props.children, { preserveFragments: true });
 *   return (
 *     <group>
 *       {"("}
 *       <indent>
 *         <sbr />
 *         <For each={items} comma line>
 *           {(item) => item}
 *         </For>
 *         <ifBreak>,</ifBreak>
 *       </indent>
 *       <sbr />
 *       {")"}
 *     </group>
 *   );
 * }
 * ```
 *
 * @param fn - Returns the children, usually `() => props.children`.
 * @param options - How to collect the children; see {@link ChildrenOptions}.
 * @returns A memo of the items, in order.
 */
export function listItems(
  fn: () => Children,
  options: ChildrenOptions = {},
): () => Children[] {
  const flatten = !options.preserveFragments;
  const parts = memo(
    () => {
      const children = fn();
      const out: Part[] = [];
      if (Array.isArray(children)) {
        for (const child of children) expand(child, flatten, flatten, out);
      } else {
        expand(children, true, flatten, out);
      }
      return out;
    },
    undefined,
    "listItems:children",
  );

  let previous: Children[] = [];
  return memo(
    () => {
      const items: Children[] = [];
      flattenParts(parts(), items);
      if (sameItems(items, previous)) return previous;
      previous = items;
      return items;
    },
    undefined,
    "listItems",
  );
}

function flattenParts(parts: Part[], out: Children[]) {
  for (const part of parts) {
    if (part instanceof Segment) {
      flattenParts(part.items(), out);
    } else {
      out.push(part);
    }
  }
}

function sameItems(a: Children[], b: Children[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Add the items `value` contributes. With `flatten`, arrays and fragments
 * contribute their elements; otherwise an array is one item. `listFlatten` is
 * the list's own mode, which applies to what a loop's callback returns.
 */
function expand(
  value: Children,
  flatten: boolean,
  listFlatten: boolean,
  out: Part[],
) {
  if (value === undefined || value === null || typeof value === "boolean") {
    return;
  }
  if (Array.isArray(value)) {
    if (!flatten) {
      out.push(value);
      return;
    }
    for (const part of value) expand(part, flatten, listFlatten, out);
  } else if (
    flatten &&
    value instanceof AlloyNode &&
    value.nodeType === FRAGMENT_NODE
  ) {
    for (let n = value.firstChild; n !== null; n = n.nextSibling) {
      expand(n, flatten, listFlatten, out);
    }
  } else if (isComponentCreator(value, For) && !setsSeparators(value.props)) {
    out.push(createLoopSegment(value.props, listFlatten));
  } else if (isComponentCreator(value, List) && !setsSeparators(value.props)) {
    const children = value.props.children;
    if (Array.isArray(children)) {
      for (const child of children) expand(child, false, false, out);
    } else {
      expand(children, true, false, out);
    }
  } else if (isExpression(value)) {
    out.push(createExpressionSegment(value, flatten, listFlatten));
  } else {
    out.push(value);
  }
}

/** An `{expression}` thunk, as opposed to a function that renders as itself. */
function isExpression(value: unknown): value is () => Children {
  return (
    typeof value === "function" &&
    !isComponentCreator(value) &&
    !_isIntrinsicCreator(value) &&
    !isRefkeyable(value)
  );
}

/**
 * An expression whose value holds several items contributes them. One that
 * holds a single item contributes the expression itself, so the item updates
 * in place and the list's items stay the same when the value changes.
 */
function createExpressionSegment(
  expression: () => Children,
  flatten: boolean,
  listFlatten: boolean,
): Segment {
  return new Segment(
    memo(() => {
      const value = expression();
      const out: Part[] = [];
      if (value === undefined || value === null || typeof value === "boolean") {
        return out;
      }
      if (
        (flatten && (Array.isArray(value) || value instanceof AlloyNode)) ||
        isExpression(value) ||
        ((isComponentCreator(value, For) || isComponentCreator(value, List)) &&
          !setsSeparators(value.props))
      ) {
        expand(value, flatten, listFlatten, out);
      } else {
        out.push(expression);
      }
      return out;
    }),
  );
}

interface LoopEntry {
  value: unknown;
  output: Part[];
  dispose: () => void;
}

function createLoopSegment(
  props: ForProps<any, any>,
  flatten: boolean,
): Segment {
  const entries: LoopEntry[] = [];
  onCleanup(() => {
    for (const entry of entries) entry.dispose();
  });

  return new Segment(
    memo(() => {
      const each = props.each;
      const source =
        typeof each === "function" ? each() : isRef(each) ? each.value : each;
      const raw = toRaw(source);
      const isMap = raw instanceof Map;
      // Reading a reactive array this way tracks it as a whole, so replacing
      // an element re-runs this memo too.
      let values: unknown[] = Array.isArray(raw)
        ? raw === source
          ? raw
          : reactiveReadArray(source as unknown[])
        : [...source];
      if (props.skipFalsy) {
        values = values.filter(
          (v) => v !== null && v !== undefined && typeof v !== "boolean",
        );
      }
      const same = isMap ? sameEntry : Object.is;
      const callback = props.children as (...args: unknown[]) => Children;

      return untrack(() => {
        let index = 0;
        while (
          index < values.length &&
          index < entries.length &&
          same(values[index], entries[index].value)
        ) {
          index++;
        }
        for (let i = index; i < entries.length; i++) entries[i].dispose();
        entries.length = index;

        for (; index < values.length; index++) {
          const value = values[index];
          const position = index;
          let dispose!: () => void;
          const output = root((d) => {
            dispose = d;
            const result = isMap
              ? callback(...(value as [unknown, unknown]), position)
              : callback(value, position);
            markBuiltIn(result, getContext()!);
            const parts: Part[] = [];
            expand(result, flatten, flatten, parts);
            return parts;
          });
          entries.push({ value, output, dispose });
        }

        const out: Part[] = [];
        for (const entry of entries) {
          for (const part of entry.output) out.push(part);
        }
        return out;
      });
    }),
  );
}

/**
 * Intrinsic elements in a callback's result are built here, not in the slot
 * that inserts them. Recording where they were built lets the slot adopt that
 * root, so text that arrives in them later counts as the slot's content.
 */
function markBuiltIn(value: Children, context: Context) {
  if (value instanceof AlloyNode) {
    setBuiltInContext(value, context);
  } else if (Array.isArray(value)) {
    for (const part of value) markBuiltIn(part, context);
  }
}

function sameEntry(a: unknown, b: unknown) {
  const [ak, av] = a as [unknown, unknown];
  const [bk, bv] = b as [unknown, unknown];
  return ak === bk && av === bv;
}
