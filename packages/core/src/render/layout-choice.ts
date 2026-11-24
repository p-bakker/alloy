/**
 * Public types and helpers for the `<layoutChoice>` intrinsic. The printer side
 * lives in `printer.ts`; see `docs/formatting.md` for the model.
 */

import type { ElementNode } from "./node.js";
import { MODE_BREAK, MODE_FLAT, type Mode } from "./printer-support.js";

/**
 * One alternative of a `<layoutChoice>`: the mode to force on some of the groups
 * inside the choice, keyed by the group's `id`. Groups an alternative
 * doesn't name lay out as usual.
 *
 * - `"break"` lays the group out as if it had `shouldBreak`.
 * - `"flat"` lays the group out flat even if it contains a hard line. The
 *   alternative is not viable if a line break still gets printed inside the
 *   group, except inside a group that the same alternative sets to
 *   `"break"`.
 */
export type LayoutChoiceAlternative = Readonly<
  Record<symbol, "flat" | "break">
>;

/**
 * What a {@link LayoutChoiceRule} learns about one alternative, laid out at the
 * position where the choice is printed. Widths are in columns.
 */
export interface LayoutChoiceResult {
  /**
   * False when a group the alternative sets to `"flat"` printed a line
   * break outside the groups it sets to `"break"`. The other fields still
   * describe what was printed.
   */
  readonly viable: boolean;
  /**
   * Every line fits `printWidth`, the last one together with the text that
   * follows the choice up to the next possible line break.
   */
  readonly fits: boolean;
  /**
   * The first line fits `printWidth`; when the choice prints on one line,
   * together with the text that follows it up to the next possible line
   * break. This is what Prettier checks.
   */
  readonly firstLineFits: boolean;
  /** Number of lines the choice's content takes, at least 1. */
  readonly lines: number;
  /** Width of the choice's first line, counted from where the choice starts. */
  readonly firstLineWidth: number;
  /** Width of the choice's last line, counted from the start of the line. */
  readonly lastLineWidth: number;
  /**
   * The last non-blank character of the choice's first line, or `""` when
   * the choice prints nothing before its first line break.
   */
  readonly firstLineEnd: string;
  /**
   * The text the alternative printed, from where the choice starts. Lines
   * after the first include their indentation. Built on first access.
   */
  readonly text: string;
  /**
   * `text` split into its lines, the first counted from where the choice
   * starts, the others with their indentation: `lineTexts.length` is
   * `lines`. Built on first access.
   */
  readonly lineTexts: readonly string[];
}

/** Where a choice is being printed. */
export interface LayoutChoicePosition {
  /** Number of alternatives. */
  readonly count: number;
  /** Column the choice starts at. */
  readonly column: number;
  /** Width of the indentation continuation lines get. */
  readonly indent: number;
  readonly printWidth: number;
}

/**
 * Picks one alternative of a `<layoutChoice>` by index. `layout(i)` lays
 * alternative `i` out on demand, so a rule that decides from the first
 * alternative costs one layout. A rule must be a pure function of what it
 * reads: the printer caches layouts.
 */
export type LayoutChoiceRule = (
  layout: (index: number) => LayoutChoiceResult,
  position: LayoutChoicePosition,
) => number;

/**
 * The default rule, Prettier's `conditionalGroup`: the first viable
 * alternative whose first line fits, otherwise the last alternative.
 */
export const firstFits: LayoutChoiceRule = (layout, { count }) => {
  for (let i = 0; i < count; i++) {
    const l = layout(i);
    if (l.viable && l.firstLineFits) return i;
  }
  return count - 1;
};

/** @internal An alternative as the printer applies it. */
export type ParsedAlternative = readonly (readonly [symbol, Mode])[];

/** @internal */
export interface ParsedChoice {
  alternatives: readonly ParsedAlternative[];
  rule: LayoutChoiceRule;
}

const parsedCache = new WeakMap<ElementNode, ParsedChoice>();

/** @internal Reads and validates a `<layoutChoice>` element's props. */
export function parseChoice(el: ElementNode): ParsedChoice {
  const cached = parsedCache.get(el);
  if (cached !== undefined) return cached;
  const data = el.data as
    | { alternatives?: unknown; rule?: unknown }
    | undefined;
  const raw = data?.alternatives;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("<layoutChoice> needs at least one alternative");
  }
  const alternatives = raw.map((alt, i): ParsedAlternative => {
    if (typeof alt !== "object" || alt === null) {
      throw new Error(`<layoutChoice> alternative ${i} is not an object`);
    }
    return Object.getOwnPropertySymbols(alt).map((id) => {
      const value = (alt as Record<symbol, unknown>)[id];
      if (value !== "flat" && value !== "break") {
        throw new Error(
          `<layoutChoice> alternative ${i} sets a group to ${String(value)}; use "flat" or "break"`,
        );
      }
      return [id, value === "flat" ? MODE_FLAT : MODE_BREAK] as const;
    });
  });
  const rule = data?.rule;
  if (rule !== undefined && typeof rule !== "function") {
    throw new Error("<layoutChoice> rule must be a function");
  }
  const parsed: ParsedChoice = {
    alternatives,
    rule: (rule as LayoutChoiceRule | undefined) ?? firstFits,
  };
  parsedCache.set(el, parsed);
  return parsed;
}
