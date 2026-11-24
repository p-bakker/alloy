/**
 * Direct AlloyNode tree printer.
 *
 * The printer walks the DOM-like AlloyNode tree directly, dispatching on
 * element `localName` and node type. Work items on the command stack carry
 * AlloyNode references or small synthetic frames for constructs that have no
 * node counterpart, such as fill continuation state, `ifBreak` alternate
 * branches, and split text segments.
 *
 * Correctness invariants:
 *
 *   - `fits` is continuation-aware (passes `restCommands`).
 *   - `breakParent` propagation runs as a prepass over the AlloyNode
 *     tree, including into `lineSuffix` content and both branches of
 *     `ifBreak` (matching Prettier's `traverseDoc`). Hardline / hbr /
 *     literalline / lbr / breakParent / TextNode-with-newline all
 *     trigger the propagation.
 *   - `lineSuffix` collects deferred `{ind, mode, frame}` commands.
 *   - `groupModeMap` carries forward-ref semantics: in `fits`,
 *     unknown groupId behaves as flat; during printing, unknown
 *     groupId yields no branch on `if-break` / `indent-if-break`.
 *   - `fill` uses `mustBeFlat=true` and a separate
 *     `firstAndSecondContentFits` measurement; comments are skipped
 *     when collecting the parts list.
 *   - `trim` rolls back trailing spaces / tabs from the `out` buffer.
 *   - String width is Prettier's CJK / east-asian / emoji-aware
 *     `getStringWidth` (vendored in `get-string-width.ts`).
 */

import {
  type LayoutChoiceResult,
  type ParsedAlternative,
  parseChoice,
} from "./layout-choice.js";
import type { AlloyNode, ElementNode, TextNode } from "./node.js";
import { COMMENT_NODE, FRAGMENT_NODE, TEXT_NODE } from "./node.js";
import type { Indent, Mode, PrintNodeOptions } from "./printer-support.js";
import {
  CURSOR_PLACEHOLDER,
  getStringWidth,
  joinOut,
  makeAlign,
  makeIndent,
  MODE_BREAK,
  MODE_FLAT,
  rootIndent,
  textHasNewline,
  textWidth,
  trimOut,
} from "./printer-support.js";

// #region Frame types

const SYNTH = Symbol("alloy:synthetic-frame");

type SynthFrame = {
  [k in typeof SYNTH]: true;
} &
  // Fill remaining state: re-print `node` but starting at `offset`.
  (
    | { kind: "fill"; node: ElementNode; offset: number }
    // Synthesize an inline list of nodes (used for fill's
    // [content, whitespace, secondContent] measurement and for
    // text-node newline expansion). Items are popped right-to-left.
    | { kind: "list"; items: Frame[] }
    // Synthesize a `line` with the given attributes (used for
    // `line-suffix-boundary` flushing a hardline-without-break).
    | { kind: "line"; hard?: boolean; soft?: boolean; literal?: boolean }
    // Synthesize an `indent` wrapping the given AlloyNode contents
    // (used by `indent-if-break` negate path).
    | { kind: "indent"; node: ElementNode }
    // End of a `<layoutChoice>` region: drops the alternative's overrides.
    | { kind: "choiceExit"; undoMark: number }
    // End of a `fits`-only `<layoutChoice>` region (see `fits`).
    | { kind: "overlayExit"; undoMark: number }
    // End of a group with an override: closes its flat region or opening.
    | {
        kind: "groupExit";
        owner: ElementNode;
        opening: FlatState | undefined;
      }
  );

/**
 * Which `"flat"` overrides are in force while printing, per owning
 * `<layoutChoice>`. An opening (a `"break"` group inside a `"flat"` group of the
 * same choice) suspends them all until it ends.
 */
interface FlatState {
  counts: Map<ElementNode, number>;
  total: number;
}

type Frame = AlloyNode | string | SynthFrame;

interface Cmd {
  ind: Indent;
  mode: Mode;
  frame: Frame;
}

// #endregion

// #region Group broken predicate

/**
 * O(1) replacement for Prettier's `propagateBreaks` prepass — the
 * `_breakCount` field on `ElementNode` is maintained eagerly during
 * insertion (see `propagateBreakDelta` in `node.ts`), so deciding
 * whether a `group` is broken is just a field read plus the
 * `shouldBreak` data flag.
 */
function isGroupBroken(el: ElementNode): boolean {
  if (el._breakCount > 0) return true;
  const data = el.data as { shouldBreak?: boolean } | undefined;
  return data?.shouldBreak === true;
}

// #endregion

// #region fits

/**
 * Whether `next`, followed by `restCommands` up to their first possible
 * line break, fits in `width` columns. `fits` may apply the overrides of
 * a `<layoutChoice>` it measures through; they are dropped again before it
 * returns, however it returns.
 */
function fits(
  next: Cmd,
  restCommands: Cmd[],
  width: number,
  hasLineSuffix: boolean,
  ctx: MeasureContext,
  mustBeFlat: boolean,
): boolean {
  const undoMark = ctx.overrideUndo.length;
  const remaining = measure(
    next,
    restCommands,
    width,
    hasLineSuffix,
    ctx,
    mustBeFlat,
  );
  if (ctx.overrideUndo.length !== undoMark) restoreOverrides(ctx, undoMark);
  return remaining >= 0;
}

/** `measure`, dropping any overrides it applied on the way. */
function measureRestoring(
  next: Cmd,
  restCommands: Cmd[],
  width: number,
  hasLineSuffix: boolean,
  ctx: MeasureContext,
  mustBeFlat: boolean,
): number {
  const undoMark = ctx.overrideUndo.length;
  const remaining = measure(
    next,
    restCommands,
    width,
    hasLineSuffix,
    ctx,
    mustBeFlat,
  );
  if (ctx.overrideUndo.length !== undoMark) restoreOverrides(ctx, undoMark);
  return remaining;
}

/**
 * The columns left of `width` at the point where `fits` would succeed, or
 * -1 where it would fail.
 */
function measure(
  next: Cmd,
  restCommands: Cmd[],
  width: number,
  hasLineSuffix: boolean,
  ctx: MeasureContext,
  mustBeFlat: boolean,
): number {
  if (width === Number.POSITIVE_INFINITY) return width;
  let restIdx = restCommands.length;
  const cmds: Cmd[] = [next];
  const out: (string | symbol)[] = [];
  const dummyInd = next.ind;
  while (width >= 0) {
    if (cmds.length === 0) {
      if (restIdx === 0) return width;
      cmds.push(restCommands[--restIdx]);
      continue;
    }
    const cmd = cmds.pop()!;
    const mode = cmd.mode;
    const frame = cmd.frame;

    if (typeof frame === "string") {
      out.push(frame);
      width -= getStringWidth(frame);
      continue;
    }

    if (isSynth(frame)) {
      switch (frame.kind) {
        case "fill": {
          const parts = collectChildren(frame.node);
          for (let i = parts.length - 1; i >= frame.offset; i--) {
            cmds.push({ ind: cmd.ind, mode, frame: parts[i] });
          }
          break;
        }
        case "list": {
          for (let i = frame.items.length - 1; i >= 0; i--) {
            cmds.push({ ind: cmd.ind, mode, frame: frame.items[i] });
          }
          break;
        }
        case "line": {
          if (mode === MODE_BREAK || frame.hard) return width;
          if (!frame.soft) {
            out.push(" ");
            width--;
          }
          break;
        }
        case "indent": {
          // Synthesized indent wrapper — same effect on width as
          // descending into the wrapped node's children.
          for (
            let c = frame.node.lastChild;
            c !== null;
            c = c.previousSibling
          ) {
            if (c.nodeType === COMMENT_NODE) continue;
            cmds.push({ ind: cmd.ind, mode, frame: c });
          }
          break;
        }
        case "overlayExit":
          restoreOverrides(ctx, frame.undoMark);
          break;
        case "choiceExit":
        case "groupExit":
          // Bookkeeping of the print in progress; nothing to measure.
          break;
      }
      continue;
    }

    // AlloyNode
    const node = frame as AlloyNode;
    const nt = node.nodeType;
    if (nt === TEXT_NODE) {
      const tn = node as TextNode;
      const text = tn.data;
      if (text === "") continue;
      if (!textHasNewline(tn)) {
        out.push(text);
        width -= textWidth(tn);
        continue;
      }
      // Multi-line text: on the first newline encountered (in MODE_FLAT
      // we treat it as forcing break — fits returns true if mode is
      // BREAK, since reaching a hard line means content fits in the
      // remaining buffer).
      // Push reversed segments.
      const items = expandMultilineText(text);
      for (let i = items.length - 1; i >= 0; i--) {
        cmds.push({ ind: cmd.ind, mode, frame: items[i] });
      }
      continue;
    }
    if (nt === COMMENT_NODE) continue;
    if (nt === FRAGMENT_NODE) {
      for (let c = node.lastChild; c !== null; c = c.previousSibling) {
        if (c.nodeType === COMMENT_NODE) continue;
        cmds.push({ ind: cmd.ind, mode, frame: c });
      }
      continue;
    }
    // ELEMENT_NODE
    const el = node as ElementNode;
    const ln = el.localName;
    switch (ln) {
      case "line":
      case "br":
        if (mode === MODE_BREAK) return width;
        out.push(" ");
        width--;
        break;
      case "softline":
      case "sbr":
        if (mode === MODE_BREAK) return width;
        break;
      case "hardline":
      case "hbr":
      case "literalline":
      case "lbr":
        return width;
      case "breakParent":
        break;
      case "trim":
        width += trimOut(out);
        break;
      case "lineSuffix":
        hasLineSuffix = true;
        break;
      case "lineSuffixBoundary":
        if (hasLineSuffix) return -1;
        break;
      case "cursor":
        // Width-neutral marker.
        break;
      case "group": {
        const data = el.data as { max?: number; id?: symbol } | undefined;
        const override =
          ctx.overrides.size > 0 ? groupOverride(ctx, data?.id) : undefined;
        let groupMode: Mode;
        if (override !== undefined) {
          if (mustBeFlat && override === MODE_BREAK) return -1;
          groupMode = override;
        } else {
          const groupMax = data?.max;
          // A group past its `max` breaks wherever it prints, so it
          // measures as broken here too.
          const broken =
            isGroupBroken(el) ||
            (groupMax !== undefined &&
              exceedsMax(el, groupMax, hasLineSuffix, ctx));
          if (mustBeFlat && broken) return -1;
          groupMode = broken ? MODE_BREAK : mode;
        }
        // alloy doesn't use expandedStates — descend into children.
        for (let c = el.lastChild; c !== null; c = c.previousSibling) {
          if (c.nodeType === COMMENT_NODE) continue;
          cmds.push({ ind: cmd.ind, mode: groupMode, frame: c });
        }
        break;
      }
      case "ifBreak": {
        const data = el.data as
          | { flatNode?: ElementNode; flatText?: string; groupId?: symbol }
          | undefined;
        const groupMode: Mode = data?.groupId
          ? readGroupMode(ctx, data.groupId) || MODE_FLAT
          : mode;
        if (groupMode === MODE_BREAK) {
          for (let c = el.lastChild; c !== null; c = c.previousSibling) {
            if (c.nodeType === COMMENT_NODE) continue;
            cmds.push({ ind: cmd.ind, mode, frame: c });
          }
        } else {
          if (data?.flatNode !== undefined) {
            cmds.push({ ind: cmd.ind, mode, frame: data.flatNode });
          } else if (data?.flatText !== undefined && data.flatText !== "") {
            cmds.push({ ind: cmd.ind, mode, frame: data.flatText });
          }
        }
        break;
      }
      case "indentIfBreak": {
        const data = el.data as
          | { groupId?: symbol; negate?: boolean }
          | undefined;
        const groupMode: Mode = data?.groupId
          ? ctx.groupModeMap[data.groupId] || MODE_FLAT
          : mode;
        // For width measurement, indent vs no-indent doesn't matter (no
        // newlines emitted in the candidate group while measuring flat,
        // and on hardline we return true). Just descend.
        for (let c = el.lastChild; c !== null; c = c.previousSibling) {
          if (c.nodeType === COMMENT_NODE) continue;
          cmds.push({ ind: cmd.ind, mode, frame: c });
        }
        // Suppress unused warning in case the linter complains.
        void groupMode;
        break;
      }
      case "layoutChoice": {
        // A choice that hasn't been decided measures as its first
        // alternative, like Prettier's `conditionalGroup` measures its
        // first state. A `max` measurement sees the content as written.
        if (ctx.natural === 0) {
          const { alternatives } = parseChoice(el);
          const undoMark = applyOverrides(ctx, alternatives[0], el, true);
          cmds.push({
            ind: cmd.ind,
            mode,
            frame: { [SYNTH]: true, kind: "overlayExit", undoMark },
          });
        }
        for (let c = el.lastChild; c !== null; c = c.previousSibling) {
          if (c.nodeType === COMMENT_NODE) continue;
          cmds.push({ ind: cmd.ind, mode, frame: c });
        }
        break;
      }
      case "fill":
      case "indent":
      case "align":
      case "dedent":
      case "dedentToRoot":
      case "markAsRoot":
      case "label":
      default:
        // Transparent for fits: descend into children.
        for (let c = el.lastChild; c !== null; c = c.previousSibling) {
          if (c.nodeType === COMMENT_NODE) continue;
          cmds.push({ ind: cmd.ind, mode, frame: c });
        }
        break;
    }
  }
  void dummyInd;
  return -1;
}

/** Per-print state shared between printing and `fits`. */
interface MeasureContext {
  /** Modes of the groups printed so far, by `id`. */
  groupModeMap: Record<symbol, Mode>;
  maxMemo: MaxMemo;
  /** Group modes forced by the `<layoutChoice>` alternatives in force, by `id`. */
  overrides: Map<symbol, Override>;
  /** Undo log for `overrides`: the entry each change replaced. */
  overrideUndo: [symbol, Override | undefined][];
  /**
   * Above 0 while a `max` group measures its content as written, without
   * any `<layoutChoice>` overrides.
   */
  natural: number;
  /** Trial layouts in progress, innermost last. */
  recordings: Recording[];
  /**
   * Undo log for `groupModeMap` while a trial layout is in progress: the
   * mode each write replaced.
   */
  modeJournal: [symbol, Mode | undefined][];
}

interface Override {
  mode: Mode;
  /** The `<layoutChoice>` whose alternative set it. */
  owner: ElementNode;
}

/**
 * What a trial layout of one `<layoutChoice>` alternative has printed so far.
 * Columns are absolute.
 */
interface Recording {
  owner: ElementNode;
  /** Length of the output buffer when the trial started. */
  outMark: number;
  startColumn: number;
  /** Line breaks printed. */
  newlines: number;
  /** Column where the first line ended. */
  firstEnd: number;
  firstChar: string;
  /** Widest of the lines after the first one that have ended. */
  restMax: number;
  /** Line breaks printed outside any opening started during the trial. */
  exposed: number;
  /** Number of openings in force when the trial started. */
  suspendBase: number;
  violated: boolean;
  /** Groups whose mode the trial wrote. */
  written: Set<symbol>;
  /** Modes of other groups the trial read, as it read them. */
  reads: Map<symbol, Mode | undefined>;
}

/**
 * Per-print memo for `exceedsMax`. Without it every enclosing `max` group
 * re-measures a nested one's subtree on top of that group's own
 * measurement, so `d` nested `max` groups cost `2^d` passes.
 *
 * Entries are keyed by node and `hasLineSuffix`, and expire when a
 * `groupModeMap` write could change what `fits` sees for an `<ifBreak>`
 * or `<indentIfBreak>` inside the subtree.
 */
interface MaxMemo {
  gen: number;
  entries: Map<ElementNode, MaxMemoEntry>;
}

interface MaxMemoEntry {
  gen: number;
  /** Indexed by `hasLineSuffix`. */
  results: [boolean | undefined, boolean | undefined];
}

function createMeasureContext(): MeasureContext {
  return {
    groupModeMap: {},
    maxMemo: { gen: 0, entries: new Map() },
    overrides: new Map(),
    overrideUndo: [],
    natural: 0,
    recordings: [],
    modeJournal: [],
  };
}

/**
 * Records a printed group's mode. `fits` reads an unknown id as flat, so
 * only a visible change expires the memo.
 */
function setGroupMode(ctx: MeasureContext, id: symbol, mode: Mode): void {
  const prev = ctx.groupModeMap[id];
  if ((prev ?? MODE_FLAT) !== mode) ctx.maxMemo.gen++;
  const recordings = ctx.recordings;
  if (recordings.length > 0) {
    ctx.modeJournal.push([id, prev]);
    recordings[recordings.length - 1].written.add(id);
  }
  ctx.groupModeMap[id] = mode;
}

/** Undoes the `groupModeMap` writes journalled after `mark`. */
function rollbackGroupModes(ctx: MeasureContext, mark: number): void {
  const journal = ctx.modeJournal;
  if (journal.length === mark) return;
  while (journal.length > mark) {
    const [id, prev] = journal.pop()!;
    if (prev === undefined) delete ctx.groupModeMap[id];
    else ctx.groupModeMap[id] = prev;
  }
  ctx.maxMemo.gen++;
}

/**
 * Reads a printed group's mode, noting the read on the innermost trial
 * layout so that a cached layout is reused only where the read gives the
 * same answer.
 */
function readGroupMode(ctx: MeasureContext, id: symbol): Mode | undefined {
  const mode = ctx.groupModeMap[id];
  const recordings = ctx.recordings;
  if (recordings.length > 0) {
    const rec = recordings[recordings.length - 1];
    if (!rec.written.has(id) && !rec.reads.has(id)) rec.reads.set(id, mode);
  }
  return mode;
}

/** The mode an alternative in force sets for group `id`, if any. */
function groupOverride(
  ctx: MeasureContext,
  id: symbol | undefined,
): Mode | undefined {
  if (id === undefined || ctx.natural > 0 || ctx.overrides.size === 0) {
    return undefined;
  }
  return ctx.overrides.get(id)?.mode;
}

/**
 * Puts an alternative's overrides in force and returns the mark to undo
 * them with. A group can be set by one `<layoutChoice>` only; `fits` passes
 * `lenient` because it may look ahead into a choice whose content is
 * already being printed.
 */
function applyOverrides(
  ctx: MeasureContext,
  alternative: ParsedAlternative,
  owner: ElementNode,
  lenient: boolean,
): number {
  const undoMark = ctx.overrideUndo.length;
  for (const [id, mode] of alternative) {
    const prev = ctx.overrides.get(id);
    if (prev !== undefined && prev.owner !== owner && !lenient) {
      throw new Error(
        "A group is set by two nested <layoutChoice> elements; only the innermost choice around a group may set it",
      );
    }
    ctx.overrideUndo.push([id, prev]);
    ctx.overrides.set(id, { mode, owner });
  }
  return undoMark;
}

function restoreOverrides(ctx: MeasureContext, undoMark: number): void {
  const undo = ctx.overrideUndo;
  while (undo.length > undoMark) {
    const [id, prev] = undo.pop()!;
    if (prev === undefined) ctx.overrides.delete(id);
    else ctx.overrides.set(id, prev);
  }
}

/**
 * Whether the flat form of a `max` group's children is wider than `max`.
 * Measures the children rather than `el` itself so that `fits` doesn't
 * recurse back in here. `fits` carries `ind` through without reading it,
 * so the result is the same at any indent and the memo can ignore it.
 */
function exceedsMax(
  el: ElementNode,
  max: number,
  hasLineSuffix: boolean,
  ctx: MeasureContext,
): boolean {
  const { maxMemo } = ctx;
  let entry = maxMemo.entries.get(el);
  if (entry === undefined || entry.gen !== maxMemo.gen) {
    entry = { gen: maxMemo.gen, results: [undefined, undefined] };
    maxMemo.entries.set(el, entry);
  }
  const slot = hasLineSuffix ? 1 : 0;
  let result = entry.results[slot];
  if (result === undefined) {
    // Measured as written: `<layoutChoice>` overrides don't apply, so the result
    // holds wherever the group is printed.
    ctx.natural++;
    try {
      result = !fits(
        { ind: rootIndent(), mode: MODE_FLAT, frame: childrenFrame(el) },
        [],
        max,
        hasLineSuffix,
        ctx,
        true,
      );
    } finally {
      ctx.natural--;
    }
    entry.results[slot] = result;
  }
  return result;
}

/**
 * Collected fresh rather than through `collectChildren`: that cache is
 * never invalidated, and a `max` group can gain children between two
 * prints of the same tree.
 */
function childrenFrame(el: ElementNode): SynthFrame {
  const items: Frame[] = [];
  for (let c = el.firstChild; c !== null; c = c.nextSibling) {
    if (c.nodeType === COMMENT_NODE) continue;
    items.push(c);
  }
  return { [SYNTH]: true, kind: "list", items };
}

// #endregion

// #region Helpers

/** An output entry `trim` would remove entirely. */
function isBlankEntry(entry: string | symbol): boolean {
  return (
    entry === CURSOR_PLACEHOLDER ||
    (typeof entry === "string" && /^[ \t]*$/.test(entry))
  );
}

function isSynth(f: Frame): f is SynthFrame {
  return typeof f === "object" && f !== null && (f as any)[SYNTH] === true;
}

/**
 * Collect the non-comment children of an element into an array
 * (in order). Used for `fill` part indexing — `fill` requires random
 * access on the parts list (offset, length), which a linked list
 * doesn't provide cheaply. Cached per ElementNode to amortize across
 * the multiple fits-measurements `fill` performs.
 */
const fillPartsCache = new WeakMap<ElementNode, AlloyNode[]>();

function collectChildren(el: ElementNode): AlloyNode[] {
  const cached = fillPartsCache.get(el);
  if (cached !== undefined) return cached;
  const out: AlloyNode[] = [];
  for (let c = el.firstChild; c !== null; c = c.nextSibling) {
    if (c.nodeType === COMMENT_NODE) continue;
    out.push(c);
  }
  fillPartsCache.set(el, out);
  return out;
}

/**
 * Expand a TextNode's `data` containing newlines into a flat list of
 * frames matching `convertText` in `to-doc.ts` — segment strings
 * separated by synthetic hardlines. Empty segments are dropped, just
 * like Prettier's `[hardline, "x", hardline, "y"]` (no empty strings).
 */
function expandMultilineText(text: string): Frame[] {
  const parts = text.split(/\r?\n/);
  const out: Frame[] = [];
  const synthHardline: SynthFrame = { [SYNTH]: true, kind: "line", hard: true };
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) out.push(synthHardline);
    if (parts[i] !== "") out.push(parts[i]);
  }
  return out;
}

// #endregion

// #region Main entry point

export interface PrintNodeResult {
  formatted: string;
  /** What `<layoutChoice>` elements cost in this print. */
  choiceStats: ChoiceStats;
}

/** Counts of the work `<layoutChoice>` elements caused during one print. */
export interface ChoiceStats {
  /** Choices printed (each decided once). */
  choices: number;
  /** Alternatives laid out speculatively. */
  trials: number;
  /** Layouts reused from the per-print cache instead of laid out again. */
  reuses: number;
}

/**
 * A cached layout of one `<layoutChoice>` alternative at one position: what it
 * printed and what it changed, so that it can be replayed instead of being
 * printed again.
 */
interface ChoiceEntry {
  /** Output buffer entries the alternative appended. */
  chunk: (string | symbol)[];
  newlines: number;
  /** End of the first line, relative to the start column. */
  firstRel: number;
  firstChar: string;
  restMax: number;
  /**
   * Where the output ended: relative to the start column when the
   * alternative printed no line break, absolute otherwise.
   */
  end: number;
  endChar: string;
  violated: boolean;
  exposed: number;
  /** Final modes of the groups the alternative wrote. */
  writes: Map<symbol, Mode>;
  reads: Map<symbol, Mode | undefined>;
  endRemeasure: boolean;
  /**
   * False when replaying it would not reproduce the print: it touched
   * pending line suffixes, or trimmed whitespace printed before it.
   */
  replayable: boolean;
}

export function printNodeToString(
  root: AlloyNode,
  options: PrintNodeOptions,
): PrintNodeResult {
  // Group "broken" status is maintained eagerly during render via
  // `propagateBreakDelta` in node.ts (which keeps `el._breakCount`
  // accurate). The `isGroupBroken` helper below reads it in O(1) so we
  // no longer need the per-print `propagateBreaks` walk over the tree.

  const ctx = createMeasureContext();
  const width = options.printWidth;
  const newLine = "\n";
  let pos = 0;
  const cmds: Cmd[] = [{ ind: rootIndent(), mode: MODE_BREAK, frame: root }];
  const out: (string | symbol)[] = [];
  let shouldRemeasure = false;
  const lineSuffix: Cmd[] = [];
  /** Bumped whenever `lineSuffix` gains or flushes commands. */
  let lineSuffixEvents = 0;

  // `<layoutChoice>` state. `flat` tracks the `"flat"` overrides in force;
  // `openings` counts the openings that suspend them.
  let flat: FlatState = { counts: new Map(), total: 0 };
  let openings = 0;
  const choiceMemo = new Map<ElementNode, Map<string, ChoiceEntry>>();
  const indentKeys = new WeakMap<Indent, string>();
  const choiceStats: ChoiceStats = { choices: 0, trials: 0, reuses: 0 };

  run(0);

  return { formatted: joinOut(out), choiceStats };

  /**
   * Prints commands until the stack is back down to `base` entries. The
   * whole print is `run(0)`; a trial layout runs the commands it pushed.
   */
  function run(base: number): void {
    while (cmds.length > base) {
      const cmd = cmds.pop()!;
      const ind = cmd.ind;
      const mode = cmd.mode;
      const frame = cmd.frame;

      // ---- string ----
      if (typeof frame === "string") {
        out.push(frame);
        if (cmds.length > 0) pos += getStringWidth(frame);
        continue;
      }

      // ---- synthetic ----
      if (isSynth(frame)) {
        switch (frame.kind) {
          case "fill":
            handleFill(frame.node, frame.offset, ind, mode);
            break;
          case "list": {
            for (let i = frame.items.length - 1; i >= 0; i--) {
              cmds.push({ ind, mode, frame: frame.items[i] });
            }
            break;
          }
          case "line":
            handleLine(!!frame.hard, !!frame.soft, !!frame.literal, ind, mode);
            break;
          case "indent":
            cmds.push({
              ind: makeIndent(ind, options),
              mode,
              frame: {
                [SYNTH]: true,
                kind: "list",
                items: collectChildren(frame.node),
              },
            });
            break;
          case "choiceExit":
          case "overlayExit":
            restoreOverrides(ctx, frame.undoMark);
            break;
          case "groupExit":
            exitOverriddenGroup(frame.owner, frame.opening);
            break;
        }
        // After-pop line-suffix flush check.
        if (cmds.length === 0 && base === 0 && lineSuffix.length > 0) {
          flushLineSuffixAtEnd();
        }
        continue;
      }

      // ---- AlloyNode ----
      const node = frame as AlloyNode;
      const nt = node.nodeType;

      if (nt === TEXT_NODE) {
        const tn = node as TextNode;
        const text = tn.data;
        if (text === "") {
          // empty text: nothing
        } else if (!textHasNewline(tn)) {
          out.push(text);
          if (cmds.length > 0) pos += textWidth(tn);
        } else {
          // multiline: expand into segments + synthetic hardlines.
          const items = expandMultilineText(text);
          for (let i = items.length - 1; i >= 0; i--) {
            cmds.push({ ind, mode, frame: items[i] });
          }
        }
      } else if (nt === COMMENT_NODE) {
        // skip
      } else if (nt === FRAGMENT_NODE) {
        for (let c = node.lastChild; c !== null; c = c.previousSibling) {
          if (c.nodeType === COMMENT_NODE) continue;
          cmds.push({ ind, mode, frame: c });
        }
      } else {
        // ELEMENT_NODE
        const el = node as ElementNode;
        handleElement(el, ind, mode);
      }

      if (cmds.length === 0 && base === 0 && lineSuffix.length > 0) {
        flushLineSuffixAtEnd();
      }
    }
  }

  function flushLineSuffixAtEnd(): void {
    if (cmds.length === 0 && lineSuffix.length > 0) {
      cmds.push(...lineSuffix.reverse());
      lineSuffix.length = 0;
      lineSuffixEvents++;
    }
  }

  // #region Closures

  function pushChildrenReversed(
    el: ElementNode,
    ind: Indent,
    mode: Mode,
  ): void {
    for (let c = el.lastChild; c !== null; c = c.previousSibling) {
      if (c.nodeType === COMMENT_NODE) continue;
      cmds.push({ ind, mode, frame: c });
    }
  }

  function handleElement(el: ElementNode, ind: Indent, mode: Mode): void {
    const ln = el.localName;
    switch (ln) {
      case "line":
      case "br":
        handleLine(false, false, false, ind, mode);
        return;
      case "softline":
      case "sbr":
        handleLine(false, true, false, ind, mode);
        return;
      case "hardline":
      case "hbr":
        handleLine(true, false, false, ind, mode);
        return;
      case "literalline":
      case "lbr":
        handleLine(true, false, true, ind, mode);
        return;
      case "breakParent":
        return;
      case "trim":
        pos -= trimOut(out);
        return;
      case "cursor":
        out.push(CURSOR_PLACEHOLDER);
        return;
      case "indent":
        pushChildrenReversed(el, makeIndent(ind, options), mode);
        return;
      case "dedent":
        pushChildrenReversed(el, makeAlign(ind, -1, options), mode);
        return;
      case "dedentToRoot":
        pushChildrenReversed(
          el,
          makeAlign(ind, Number.NEGATIVE_INFINITY, options),
          mode,
        );
        return;
      case "markAsRoot":
        pushChildrenReversed(
          el,
          makeAlign(ind, { type: "root" }, options),
          mode,
        );
        return;
      case "align": {
        const data = el.data as
          | {
              count?: number | string;
              width?: number | string;
              string?: string;
            }
          | undefined;
        const widthOrString = data?.count ?? data?.width ?? data?.string ?? 0;
        pushChildrenReversed(el, makeAlign(ind, widthOrString, options), mode);
        return;
      }
      case "label":
        pushChildrenReversed(el, ind, mode);
        return;
      case "lineSuffix": {
        // Defer contents as a single list frame; capture current ind and mode.
        lineSuffix.push({
          ind,
          mode,
          frame: {
            [SYNTH]: true,
            kind: "list",
            items: collectChildren(el),
          },
        });
        lineSuffixEvents++;
        return;
      }
      case "lineSuffixBoundary":
        if (lineSuffix.length > 0) {
          // Synthesize hardlineWithoutBreakParent.
          cmds.push({
            ind,
            mode,
            frame: { [SYNTH]: true, kind: "line", hard: true },
          });
        }
        return;
      case "group":
        handleGroup(el, ind, mode);
        return;
      case "layoutChoice":
        handleChoice(el, ind, mode);
        return;
      case "ifBreak":
        handleIfBreak(el, ind, mode);
        return;
      case "indentIfBreak":
        handleIndentIfBreak(el, ind, mode);
        return;
      case "fill":
        handleFillElement(el, ind, mode);
        return;
      default:
        // Unknown: transparent container.
        pushChildrenReversed(el, ind, mode);
        return;
    }
  }

  function handleGroup(el: ElementNode, ind: Indent, mode: Mode): void {
    const data = el.data as
      | { shouldBreak?: boolean; id?: symbol; max?: number }
      | undefined;
    const groupId = data?.id;
    const override =
      groupId !== undefined && ctx.overrides.size > 0 && ctx.natural === 0
        ? ctx.overrides.get(groupId)
        : undefined;
    if (override !== undefined) {
      shouldRemeasure = false;
      enterOverriddenGroup(override, ind);
      pushChildrenReversedAtMode(el, ind, override.mode);
      setGroupMode(ctx, groupId!, override.mode);
      return;
    }
    const max = data?.max;
    const broken =
      isGroupBroken(el) ||
      (max !== undefined && exceedsMax(el, max, lineSuffix.length > 0, ctx));

    switch (mode) {
      case MODE_FLAT: {
        if (!shouldRemeasure) {
          // Stay flat (or step into break if shouldBreak).
          const m: Mode = broken ? MODE_BREAK : MODE_FLAT;
          pushChildrenReversedAtMode(el, ind, m);
          break;
        }
      }
      // fallthrough
      // eslint-disable-next-line no-fallthrough
      case MODE_BREAK: {
        shouldRemeasure = false;
        // Measuring the group itself matches Prettier: `fits` descends into
        // a group's children at the group's mode. A `max` group hands over
        // its children instead, or `fits` would re-run the `max` check.
        const next: Cmd = {
          ind,
          mode: MODE_FLAT,
          frame: max !== undefined ? childrenFrame(el) : el,
        };
        const rem = width - pos;
        const hasLS = lineSuffix.length > 0;
        if (!broken && fits(next, cmds, rem, hasLS, ctx, false)) {
          // Push children flat.
          pushChildrenReversedAtMode(el, ind, MODE_FLAT);
        } else {
          // Push children broken.
          pushChildrenReversedAtMode(el, ind, MODE_BREAK);
        }
        break;
      }
    }
    if (groupId) {
      setGroupMode(
        ctx,
        groupId,
        cmds.length > 0 ? cmds[cmds.length - 1].mode : mode,
      );
    }
  }

  function pushChildrenReversedAtMode(
    el: ElementNode,
    ind: Indent,
    mode: Mode,
  ): void {
    for (let c = el.lastChild; c !== null; c = c.previousSibling) {
      if (c.nodeType === COMMENT_NODE) continue;
      cmds.push({ ind, mode, frame: c });
    }
  }

  function handleIfBreak(el: ElementNode, ind: Indent, mode: Mode): void {
    const data = el.data as
      | { flatNode?: ElementNode; flatText?: string; groupId?: symbol }
      | undefined;
    const groupMode: Mode | undefined = data?.groupId
      ? readGroupMode(ctx, data.groupId)
      : mode;
    if (groupMode === MODE_BREAK) {
      // Push children (the breakContents).
      pushChildrenReversed(el, ind, mode);
    } else if (groupMode === MODE_FLAT) {
      if (data?.flatNode !== undefined) {
        cmds.push({ ind, mode, frame: data.flatNode });
      } else if (data?.flatText !== undefined && data.flatText !== "") {
        cmds.push({ ind, mode, frame: data.flatText });
      }
    }
    // groupMode === undefined: emit nothing (matches prettier).
  }

  function handleIndentIfBreak(el: ElementNode, ind: Indent, mode: Mode): void {
    const data = el.data as { groupId?: symbol; negate?: boolean } | undefined;
    const groupMode: Mode | undefined = data?.groupId
      ? readGroupMode(ctx, data.groupId)
      : mode;
    const negate = !!data?.negate;
    if (groupMode === MODE_BREAK) {
      if (negate) {
        // breakContents = original children (no indent).
        pushChildrenReversed(el, ind, mode);
      } else {
        // breakContents = indent(children).
        pushChildrenReversed(el, makeIndent(ind, options), mode);
      }
    } else if (groupMode === MODE_FLAT) {
      if (negate) {
        // flatContents = indent(children).
        pushChildrenReversed(el, makeIndent(ind, options), mode);
      } else {
        // flatContents = original children.
        pushChildrenReversed(el, ind, mode);
      }
    }
  }

  function handleFillElement(el: ElementNode, ind: Indent, mode: Mode): void {
    handleFill(el, 0, ind, mode);
  }

  function handleFill(
    el: ElementNode,
    offset: number,
    indArg?: Indent,
    modeArg?: Mode,
  ): void {
    const ind = indArg ?? rootIndent();
    const mode = modeArg ?? MODE_BREAK;
    const parts = collectChildren(el);
    const rem = width - pos;
    const length = parts.length - offset;
    if (length === 0) return;
    const content = parts[offset + 0];
    const whitespace = parts[offset + 1];
    const contentFlatCmd: Cmd = { ind, mode: MODE_FLAT, frame: content };
    const contentBreakCmd: Cmd = { ind, mode: MODE_BREAK, frame: content };
    const contentFits = fits(
      contentFlatCmd,
      [],
      rem,
      lineSuffix.length > 0,
      ctx,
      true,
    );
    if (length === 1) {
      if (contentFits) cmds.push(contentFlatCmd);
      else cmds.push(contentBreakCmd);
      return;
    }
    const whitespaceFlatCmd: Cmd = {
      ind,
      mode: MODE_FLAT,
      frame: whitespace,
    };
    const whitespaceBreakCmd: Cmd = {
      ind,
      mode: MODE_BREAK,
      frame: whitespace,
    };
    if (length === 2) {
      if (contentFits) cmds.push(whitespaceFlatCmd, contentFlatCmd);
      else cmds.push(whitespaceBreakCmd, contentBreakCmd);
      return;
    }
    const secondContent = parts[offset + 2];
    const remainingCmd: Cmd = {
      ind,
      mode,
      frame: { [SYNTH]: true, kind: "fill", node: el, offset: offset + 2 },
    };
    const firstAndSecondListFrame: SynthFrame = {
      [SYNTH]: true,
      kind: "list",
      items: [content, whitespace, secondContent],
    };
    const firstAndSecondContentFits = fits(
      { ind, mode: MODE_FLAT, frame: firstAndSecondListFrame },
      [],
      rem,
      lineSuffix.length > 0,
      ctx,
      true,
    );
    if (firstAndSecondContentFits) {
      cmds.push(remainingCmd, whitespaceFlatCmd, contentFlatCmd);
    } else if (contentFits) {
      cmds.push(remainingCmd, whitespaceBreakCmd, contentFlatCmd);
    } else {
      cmds.push(remainingCmd, whitespaceBreakCmd, contentBreakCmd);
    }
  }

  function handleLine(
    hard: boolean,
    soft: boolean,
    literal: boolean,
    ind: Indent,
    mode: Mode,
  ): void {
    switch (mode) {
      case MODE_FLAT:
        if (!hard) {
          if (!soft) {
            out.push(" ");
            pos += 1;
          }
          break;
        } else {
          shouldRemeasure = true;
        }
      // fallthrough
      // eslint-disable-next-line no-fallthrough
      case MODE_BREAK:
        if (lineSuffix.length > 0) {
          // Re-push the line as a synthetic frame and then the suffix.
          cmds.push({
            ind,
            mode,
            frame: {
              [SYNTH]: true,
              kind: "line",
              hard,
              soft,
              literal,
            },
          });
          for (let i = lineSuffix.length - 1; i >= 0; i--) {
            cmds.push(lineSuffix[i]);
          }
          lineSuffix.length = 0;
          lineSuffixEvents++;
          break;
        }
        if (literal) {
          if (ctx.recordings.length > 0) noteNewline();
          if (ind.root) {
            out.push(newLine, ind.root.value);
            pos = ind.root.length;
          } else {
            out.push(newLine);
            pos = 0;
          }
        } else {
          pos -= trimOut(out);
          if (ctx.recordings.length > 0) noteNewline();
          out.push(newLine + ind.value);
          pos = ind.length;
        }
        break;
    }
  }

  // #endregion

  // #region Choices

  /**
   * Prints a `<layoutChoice>`. In break mode its rule picks an alternative from
   * trial layouts. In flat mode, where an enclosing group has measured it
   * as one line, it takes the first viable alternative that adds no line
   * break outside its openings.
   */
  function handleChoice(el: ElementNode, ind: Indent, mode: Mode): void {
    const { alternatives, rule } = parseChoice(el);
    const count = alternatives.length;
    choiceStats.choices++;
    const pickFlat = mode === MODE_FLAT && !shouldRemeasure;
    shouldRemeasure = false;
    const startColumn = pos;
    const trailing = trailingWidth();
    const positionKey =
      (mode === MODE_FLAT ? "f|" : "b|") +
      indentKey(ind) +
      "|" +
      clampColumn(startColumn) +
      "|" +
      clampColumn(trailing);
    const entries: (ChoiceEntry | undefined)[] = new Array(count);
    const entryFor = (i: number): ChoiceEntry =>
      (entries[i] ??= layOut(el, alternatives[i], i, ind, mode, positionKey));

    let chosen: number;
    if (pickFlat) {
      chosen = -1;
      for (let i = 0; i < count && chosen < 0; i++) {
        const e = entryFor(i);
        if (!e.violated && e.exposed === 0) chosen = i;
      }
      for (let i = 0; i < count && chosen < 0; i++) {
        if (!entryFor(i).violated) chosen = i;
      }
      if (chosen < 0) chosen = 0;
    } else {
      chosen = rule(
        (i) => {
          if (!Number.isInteger(i) || i < 0 || i >= count) {
            throw new Error(
              `<layoutChoice> rule asked for alternative ${i} of ${count}`,
            );
          }
          return toLayout(entryFor(i), startColumn, trailing);
        },
        { count, column: startColumn, indent: ind.length, printWidth: width },
      );
      if (!Number.isInteger(chosen) || chosen < 0 || chosen >= count) {
        throw new Error(
          `<layoutChoice> rule returned ${chosen}; expected an index below ${count}`,
        );
      }
    }

    const entry = entryFor(chosen);
    if (entry.replayable) {
      replay(entry, startColumn);
    } else {
      // Print it for real; the trial can't be replayed here.
      const undoMark = applyOverrides(ctx, alternatives[chosen], el, false);
      cmds.push({
        ind,
        mode,
        frame: { [SYNTH]: true, kind: "choiceExit", undoMark },
      });
      pushChildrenReversedAtMode(el, ind, mode);
    }
  }

  /**
   * The layout of one alternative at the current position: from the
   * per-print cache when an earlier layout at the same position read the
   * same group modes, otherwise from a trial.
   */
  function layOut(
    el: ElementNode,
    alternative: ParsedAlternative,
    index: number,
    ind: Indent,
    mode: Mode,
    positionKey: string,
  ): ChoiceEntry {
    let byKey = choiceMemo.get(el);
    const key = index + "|" + positionKey;
    const cached = byKey?.get(key);
    if (cached !== undefined && readsStillHold(cached)) {
      choiceStats.reuses++;
      return cached;
    }
    const entry = trial(el, alternative, ind, mode);
    if (entry.replayable) {
      if (byKey === undefined) choiceMemo.set(el, (byKey = new Map()));
      byKey.set(key, entry);
    }
    return entry;
  }

  function readsStillHold(entry: ChoiceEntry): boolean {
    for (const [id, mode] of entry.reads) {
      if (ctx.groupModeMap[id] !== mode) return false;
    }
    return true;
  }

  /**
   * Prints `el`'s content with `alternative` in force, measures what it
   * printed, and rolls every bit of printer state back.
   */
  function trial(
    el: ElementNode,
    alternative: ParsedAlternative,
    ind: Indent,
    mode: Mode,
  ): ChoiceEntry {
    choiceStats.trials++;
    const base = cmds.length;
    const outMark = out.length;
    // `trim` at a line break can eat whitespace printed before the trial;
    // keep what it could reach so it can be put back.
    let tailStart = outMark;
    while (tailStart > 0 && isBlankEntry(out[tailStart - 1])) tailStart--;
    if (tailStart > 0) tailStart--;
    const tail = out.slice(tailStart, outMark);
    const savedPos = pos;
    const savedRemeasure = shouldRemeasure;
    const savedLineSuffix = lineSuffix.slice();
    const savedLineSuffixEvents = lineSuffixEvents;
    const journalMark = ctx.modeJournal.length;
    const rec: Recording = {
      owner: el,
      outMark,
      startColumn: pos,
      newlines: 0,
      firstEnd: 0,
      firstChar: "",
      restMax: 0,
      exposed: 0,
      suspendBase: openings,
      violated: false,
      written: new Set(),
      reads: new Map(),
    };
    ctx.recordings.push(rec);
    const undoMark = applyOverrides(ctx, alternative, el, false);
    cmds.push({
      ind,
      mode,
      frame: { [SYNTH]: true, kind: "choiceExit", undoMark },
    });
    pushChildrenReversedAtMode(el, ind, mode);
    try {
      run(base);
    } finally {
      ctx.recordings.pop();
    }

    let tailIntact = out.length >= outMark;
    for (let i = 0; tailIntact && i < tail.length; i++) {
      tailIntact = out[tailStart + i] === tail[i];
    }
    const writes = new Map<symbol, Mode>();
    for (let i = journalMark; i < ctx.modeJournal.length; i++) {
      const id = ctx.modeJournal[i][0];
      writes.set(id, ctx.groupModeMap[id]);
    }
    const entry: ChoiceEntry = {
      chunk: out.length >= outMark ? out.slice(outMark) : [],
      newlines: rec.newlines,
      firstRel: rec.firstEnd - rec.startColumn,
      firstChar: rec.firstChar,
      restMax: rec.restMax,
      end: rec.newlines > 0 ? pos : pos - rec.startColumn,
      endChar: lastCharSince(outMark),
      violated: rec.violated,
      exposed: rec.exposed,
      writes,
      reads: rec.reads,
      endRemeasure: shouldRemeasure,
      replayable:
        tailIntact &&
        savedLineSuffix.length === 0 &&
        lineSuffixEvents === savedLineSuffixEvents,
    };

    out.length = tailStart;
    for (const t of tail) out.push(t);
    pos = savedPos;
    shouldRemeasure = savedRemeasure;
    lineSuffix.length = 0;
    for (const c of savedLineSuffix) lineSuffix.push(c);
    lineSuffixEvents = savedLineSuffixEvents;
    rollbackGroupModes(ctx, journalMark);
    // Fold what the trial read into the enclosing trial, if any.
    mergeReads(entry.reads);
    return entry;
  }

  /** Re-applies a cached layout in place of printing it again. */
  function replay(entry: ChoiceEntry, startColumn: number): void {
    const rec = ctx.recordings[ctx.recordings.length - 1];
    if (rec !== undefined) {
      if (entry.newlines > 0) {
        const firstEnd = startColumn + entry.firstRel;
        if (rec.newlines === 0) {
          rec.firstEnd = firstEnd;
          rec.firstChar = entry.firstChar || lastCharSince(rec.outMark);
        } else {
          rec.restMax = Math.max(rec.restMax, firstEnd);
        }
        rec.restMax = Math.max(rec.restMax, entry.restMax);
        rec.newlines += entry.newlines;
        if (openings === rec.suspendBase) rec.exposed += entry.exposed;
        if (entry.exposed > 0 && flatInForce(rec.owner)) rec.violated = true;
      }
      mergeReads(entry.reads);
    }
    for (const c of entry.chunk) out.push(c);
    pos = entry.newlines > 0 ? entry.end : startColumn + entry.end;
    shouldRemeasure = entry.endRemeasure;
    for (const [id, mode] of entry.writes) setGroupMode(ctx, id, mode);
  }

  function mergeReads(reads: Map<symbol, Mode | undefined>): void {
    const rec = ctx.recordings[ctx.recordings.length - 1];
    if (rec === undefined) return;
    for (const [id, mode] of reads) {
      if (!rec.written.has(id) && !rec.reads.has(id)) rec.reads.set(id, mode);
    }
  }

  /** Accounts a line break, about to be printed, to the innermost trial. */
  function noteNewline(): void {
    const rec = ctx.recordings[ctx.recordings.length - 1];
    if (rec.newlines === 0) {
      rec.firstEnd = pos;
      rec.firstChar = lastCharSince(rec.outMark);
    } else {
      rec.restMax = Math.max(rec.restMax, pos);
    }
    rec.newlines++;
    if (openings === rec.suspendBase) rec.exposed++;
    if (flatInForce(rec.owner)) rec.violated = true;
  }

  /** Whether a `"flat"` group set by `owner` encloses the current point. */
  function flatInForce(owner: ElementNode): boolean {
    return flat.total > 0 && (flat.counts.get(owner) ?? 0) > 0;
  }

  /**
   * Starts a group whose mode an alternative sets. A `"flat"` group joins
   * the flat region of its choice; a `"break"` group inside such a region
   * is an opening, which suspends every flat region until it ends.
   */
  function enterOverriddenGroup(override: Override, ind: Indent): void {
    const owner = override.owner;
    let opening: FlatState | undefined;
    if (override.mode === MODE_FLAT) {
      flat.counts.set(owner, (flat.counts.get(owner) ?? 0) + 1);
      flat.total++;
    } else if ((flat.counts.get(owner) ?? 0) > 0) {
      opening = flat;
      flat = { counts: new Map(), total: 0 };
      openings++;
    } else {
      return;
    }
    cmds.push({
      ind,
      mode: override.mode,
      frame: { [SYNTH]: true, kind: "groupExit", owner, opening },
    });
  }

  function exitOverriddenGroup(
    owner: ElementNode,
    opening: FlatState | undefined,
  ): void {
    if (opening !== undefined) {
      flat = opening;
      openings--;
      return;
    }
    const n = flat.counts.get(owner)! - 1;
    if (n === 0) flat.counts.delete(owner);
    else flat.counts.set(owner, n);
    flat.total--;
  }

  /**
   * Width of what follows the current point up to its first possible line
   * break, capped just past the print width.
   */
  function trailingWidth(): number {
    const cap = width + 1;
    const remaining = measureRestoring(
      {
        ind: rootIndent(),
        mode: MODE_FLAT,
        frame: { [SYNTH]: true, kind: "list", items: [] },
      },
      cmds,
      cap,
      lineSuffix.length > 0,
      ctx,
      false,
    );
    return remaining < 0 ? cap : cap - remaining;
  }

  /**
   * Past the print width every fits check fails alike, so positions there
   * lay out alike.
   */
  function clampColumn(column: number): number {
    return column > width ? width + 1 : column;
  }

  function indentKey(ind: Indent): string {
    let key = indentKeys.get(ind);
    if (key === undefined) {
      key = ind.queue.map((p) => p.type[0] + (p.n ?? "")).join(",");
      if (ind.root !== undefined) key += "^" + indentKey(ind.root);
      indentKeys.set(ind, key);
    }
    return key;
  }

  /**
   * The last non-blank character on the current line, looking back no
   * further than output entry `mark`.
   */
  function lastCharSince(mark: number): string {
    for (let i = out.length - 1; i >= mark; i--) {
      const s = out[i];
      if (typeof s !== "string") continue;
      for (let j = s.length - 1; j >= 0; j--) {
        const c = s[j];
        if (c === "\n") return "";
        if (c !== " " && c !== "\t") return c;
      }
    }
    return "";
  }

  function toLayout(
    entry: ChoiceEntry,
    startColumn: number,
    trailing: number,
  ): LayoutChoiceResult {
    let text: string | undefined;
    let lineTexts: readonly string[] | undefined;
    const textOf = () =>
      (text ??= entry.chunk
        .filter((c): c is string => typeof c === "string")
        .join(""));
    const lineTextsOf = () => (lineTexts ??= textOf().split("\n"));
    if (entry.newlines === 0) {
      const end = startColumn + entry.end;
      const fitsLine = end + trailing <= width;
      return {
        viable: !entry.violated,
        fits: fitsLine,
        firstLineFits: fitsLine,
        lines: 1,
        firstLineWidth: entry.end,
        lastLineWidth: end,
        firstLineEnd: entry.endChar,
        get text() {
          return textOf();
        },
        get lineTexts() {
          return lineTextsOf();
        },
      };
    }
    const firstEnd = startColumn + entry.firstRel;
    return {
      viable: !entry.violated,
      fits:
        firstEnd <= width &&
        entry.restMax <= width &&
        entry.end + trailing <= width,
      firstLineFits: firstEnd <= width,
      lines: entry.newlines + 1,
      firstLineWidth: entry.firstRel,
      lastLineWidth: entry.end,
      firstLineEnd: entry.firstChar,
      get text() {
        return textOf();
      },
      get lineTexts() {
        return lineTextsOf();
      },
    };
  }

  // #endregion
}

// #endregion
