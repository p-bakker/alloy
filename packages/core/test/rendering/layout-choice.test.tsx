import { describe, expect, it } from "vitest";

import {
  type Children,
  type LayoutChoiceResult,
  type LayoutChoiceRule,
} from "../../src/index.js";
import { printNodeToString } from "../../src/render/printer.js";
import { renderTree } from "../../src/test-render.js";

// Rust-like components built from core intrinsics, with rustfmt's rules
// written out here. They show what a language package would write; the
// examples are rustfmt's output at its default 100 columns.

const RUST = { printWidth: 100, tabWidth: 4 };
const FN_CALL_WIDTH = 60;
const CHAIN_WIDTH = 60;

/** Statements inside a function body, one per line. */
function Body(props: { children: Children[] }) {
  return (
    <>
      {"fn f() {"}
      <indent>
        {props.children.map((c) => (
          <>
            <hardline />
            {c}
          </>
        ))}
      </indent>
      <hardline />
      {"}"}
    </>
  );
}

/**
 * `(a, b)`, or one argument per line with a trailing comma. The last
 * argument sits in group `last` when given, so a choice can set it.
 */
function Args(props: {
  args: Children[];
  id?: symbol;
  last?: symbol;
  max?: number;
}) {
  const id = props.id ?? Symbol("args");
  const n = props.args.length;
  return (
    <group id={id} max={props.max}>
      {"("}
      <indentIfBreak groupId={id}>
        <softline />
        {props.args.map((a, i) =>
          i < n - 1 ? (
            <>
              {a}
              {","}
              <line />
            </>
          ) : props.last ? (
            <group id={props.last}>{a}</group>
          ) : (
            a
          ),
        )}
        <ifBreak>{","}</ifBreak>
      </indentIfBreak>
      <softline />
      {")"}
    </group>
  );
}

/**
 * rustfmt's call: flat if the arguments fit in 60 columns; otherwise, when
 * the last argument can hug, keep the head on the line if it and the last
 * argument's first line fit in 60; otherwise one argument per line.
 */
const hugLast: LayoutChoiceRule = (layout) => {
  const flat = layout(0);
  // `firstLineWidth` counts from `(`; the cap counts the arguments only.
  if (flat.viable && flat.lines === 1 && flat.fits) {
    if (flat.firstLineWidth - 2 <= FN_CALL_WIDTH) return 0;
  }
  const hug = layout(1);
  if (hug.viable && hug.firstLineFits) {
    if (hug.firstLineWidth - 1 <= FN_CALL_WIDTH) return 1;
  }
  return 2;
};

function Call(props: {
  callee: string;
  args: Children[];
  /** The last argument may hug (rustfmt decides this from its kind). */
  hug?: boolean;
  /** Width budget for the whole call (rustfmt's sole nested call). */
  budget?: number;
}) {
  if (!props.hug) {
    const cap =
      props.budget !== undefined
        ? props.budget - props.callee.length
        : FN_CALL_WIDTH + 2;
    return (
      <>
        {props.callee}
        <Args args={props.args} max={cap} />
      </>
    );
  }
  const args = Symbol("args");
  const last = Symbol("last");
  return (
    <>
      {props.callee}
      <layoutChoice
        alternatives={[
          { [args]: "flat" },
          { [args]: "flat", [last]: "break" },
          { [args]: "break" },
        ]}
        rule={hugLast}
      >
        <Args args={props.args} id={args} last={last} />
      </layoutChoice>
    </>
  );
}

function Closure(props: { params: string; children: Children[] }) {
  return (
    <>
      {`|${props.params}| {`}
      <indent>
        {props.children.map((c) => (
          <>
            <hardline />
            {c}
          </>
        ))}
      </indent>
      <hardline />
      {"}"}
    </>
  );
}

const opens = (c: string) => c === "(" || c === "{" || c === "[";

/**
 * rustfmt's `choose_rhs` and `prefer_next_line`. Alternative 0 keeps the
 * value after `=`, alternative 1 starts it on the next line; in the latter
 * the value is everything after the first line break.
 */
const chooseRhs: LayoutChoiceRule = (layout) => {
  const same = layout(0);
  if (same.viable && same.lines === 1 && same.fits) return 0;
  const next = layout(1);
  if (!next.fits) return 0;
  if (!same.fits) return 1;
  const value = next.lineTexts.slice(1);
  if (value.length === 1) return 1;
  if (same.lines - 1 > value.length - 1 + 1) return 1;
  const end = same.firstLineEnd;
  if (opens(end) && value[0].trimEnd().slice(-1) !== end) return 1;
  return 0;
};

function Let(props: { name: string; children: Children }) {
  const eq = Symbol("eq");
  return (
    <>
      {"let "}
      {props.name}
      <layoutChoice
        alternatives={[{ [eq]: "flat" }, { [eq]: "break" }]}
        rule={chooseRhs}
      >
        {" ="}
        <group id={eq}>
          <indent>
            <line />
          </indent>
        </group>
        <indentIfBreak groupId={eq}>{props.children}</indentIfBreak>
      </layoutChoice>
      {";"}
    </>
  );
}

/**
 * rustfmt's method chain: flat if it fits in 60 columns; otherwise compare
 * the last call hugged on the chain's line against the chain broken one
 * link per line, by the number of lines the last link takes.
 */
function chainRule(linesBeforeLastLink: number): LayoutChoiceRule {
  return (layout) => {
    const flat = layout(0);
    if (flat.viable && flat.lines === 1 && flat.fits) {
      if (flat.firstLineWidth <= CHAIN_WIDTH) return 0;
    }
    const hug = layout(1);
    const couldFit =
      hug.viable && hug.firstLineFits && hug.firstLineWidth <= CHAIN_WIDTH;
    if (couldFit && hug.lines >= 5) return 1;
    if (!couldFit) return 2;
    const own = layout(2);
    if (!own.fits) return 1;
    return own.lines - linesBeforeLastLink >= hug.lines ? 1 : 2;
  };
}

function Chain(props: {
  root: string;
  links: string[];
  lastMethod: string;
  lastArgs: Children[];
}) {
  const links = Symbol("links");
  const lastArgs = Symbol("lastArgs");
  return (
    <layoutChoice
      alternatives={[
        { [links]: "flat" },
        { [links]: "flat", [lastArgs]: "break" },
        { [links]: "break" },
      ]}
      rule={chainRule(1 + props.links.length)}
    >
      <group id={links}>
        {props.root}
        <indentIfBreak groupId={links}>
          {props.links.map((l) => (
            <>
              <softline />
              {l}
            </>
          ))}
          <softline />
          {props.lastMethod}
          <Args args={props.lastArgs} id={lastArgs} max={FN_CALL_WIDTH + 2} />
        </indentIfBreak>
      </group>
    </layoutChoice>
  );
}

function print(el: Children, opts = RUST) {
  return printNodeToString(renderTree(el), opts);
}

describe("layoutChoice: rustfmt's `let` (choose_rhs)", () => {
  it("moves the value to the next line when it then fits on one line", () => {
    expect(
      <Body>
        {[
          <Let name="my_extremely_long_variable_name">
            <Call
              callee="some_function_that_takes_args"
              args={["argument_one_long", "argument_two_long"]}
            />
          </Let>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            let my_extremely_long_variable_name =
                some_function_that_takes_args(argument_one_long, argument_two_long);
        }
      `,
      RUST,
    );
  });

  it("keeps the value after `=` when it breaks on the next line too", () => {
    expect(
      <Body>
        {[
          <Let name="my_extremely_long_variable_name">
            <Call
              callee="some_function_that_takes_args"
              args={[
                "argument_one_long",
                "argument_two_long",
                "argument_three_long_long_long",
              ]}
            />
          </Let>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            let my_extremely_long_variable_name = some_function_that_takes_args(
                argument_one_long,
                argument_two_long,
                argument_three_long_long_long,
            );
        }
      `,
      RUST,
    );
  });

  it("keeps a value that fits on the `=` line there", () => {
    expect(
      <Body>
        {[
          <Let name="x">
            <Call callee="f" args={["a", "b"]} />
          </Let>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            let x = f(a, b);
        }
      `,
      RUST,
    );
  });
});

describe("layoutChoice: hugging the last argument", () => {
  it("keeps the head on one line and lets a closure open up", () => {
    expect(
      <Body>
        {[
          <>
            <Call
              callee="outer"
              hug
              args={[
                "c",
                <Closure params="x">{["body(x);", "other(x)"]}</Closure>,
              ]}
            />
            {";"}
          </>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            outer(c, |x| {
                body(x);
                other(x)
            });
        }
      `,
      RUST,
    );
  });

  it("breaks every argument when the head is over 60 columns", () => {
    expect(
      <Body>
        {[
          <>
            <Call
              callee="outer"
              hug
              args={[
                "argument_number_one_long",
                "argument_number_two_long_xxx",
                <Closure params="x">{["body(x);", "other(x)"]}</Closure>,
              ]}
            />
            {";"}
          </>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            outer(
                argument_number_one_long,
                argument_number_two_long_xxx,
                |x| {
                    body(x);
                    other(x)
                },
            );
        }
      `,
      RUST,
    );
  });

  it("hugs at exactly 60 columns of head", () => {
    expect(
      <Body>
        {[
          <>
            <Call
              callee="outer"
              hug
              args={[
                "argument_number_one_long",
                "argument_number_two_long_xx",
                <Closure params="x">{["body(x);", "other(x)"]}</Closure>,
              ]}
            />
            {";"}
          </>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            outer(argument_number_one_long, argument_number_two_long_xx, |x| {
                body(x);
                other(x)
            });
        }
      `,
      RUST,
    );
  });

  it("hugs a sole nested call that breaks within its 60-column budget", () => {
    expect(
      <Body>
        {[
          <>
            <Call
              callee="outer_function"
              hug
              args={[
                <Call
                  callee="inner_function"
                  budget={FN_CALL_WIDTH}
                  args={[
                    "argument_number_one",
                    "argument_number_two_two",
                    "argume",
                  ]}
                />,
              ]}
            />
            {";"}
          </>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            outer_function(inner_function(
                argument_number_one,
                argument_number_two_two,
                argume,
            ));
        }
      `,
      RUST,
    );
  });

  it("doesn't hug when an earlier argument spans lines", () => {
    expect(
      <Body>
        {[
          <>
            <Call
              callee="outer"
              hug
              args={[
                <Closure params="x">{["body(x);", "other(x)"]}</Closure>,
                "c",
              ]}
            />
            {";"}
          </>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            outer(
                |x| {
                    body(x);
                    other(x)
                },
                c,
            );
        }
      `,
      RUST,
    );
  });

  it("keeps a hugged call hugged as the value of a `let`", () => {
    expect(
      <Body>
        {[
          <Let name="v">
            <Call
              callee="outer"
              hug
              args={[
                "c",
                <Closure params="x">{["body(x);", "other(x)"]}</Closure>,
              ]}
            />
          </Let>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            let v = outer(c, |x| {
                body(x);
                other(x)
            });
        }
      `,
      RUST,
    );
  });
});

describe("layoutChoice: rustfmt's method chain", () => {
  it("puts the links on their own lines when that keeps the last call flat", () => {
    expect(
      <Body>
        {[
          <>
            <Chain
              root="receiver"
              links={[".method_one()"]}
              lastMethod=".method_two"
              lastArgs={[
                "argument_number_one_long_long",
                "argument_number_two_long_xx",
              ]}
            />
            {";"}
          </>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            receiver
                .method_one()
                .method_two(argument_number_one_long_long, argument_number_two_long_xx);
        }
      `,
      RUST,
    );
  });

  it("keeps a chain within 60 columns on one line", () => {
    expect(
      <Body>
        {[
          <>
            <Chain
              root="receiver"
              links={[".method_one()"]}
              lastMethod=".method_two"
              lastArgs={["aaaaaaaaaaaaaaaaaaaaaaaaaa"]}
            />
            {";"}
          </>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            receiver.method_one().method_two(aaaaaaaaaaaaaaaaaaaaaaaaaa);
        }
      `,
      RUST,
    );
  });

  it("hugs the last call when it takes as many lines either way", () => {
    expect(
      <Body>
        {[
          <>
            <Chain
              root="receiver"
              links={[".method_one()"]}
              lastMethod=".method_two"
              lastArgs={[
                "argument_number_one_long_long_long_long_long_long_long_long_long_long_long_long",
              ]}
            />
            {";"}
          </>,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            receiver.method_one().method_two(
                argument_number_one_long_long_long_long_long_long_long_long_long_long_long_long,
            );
        }
      `,
      RUST,
    );
  });
});

describe("layoutChoice: Prettier's call arguments (firstFits)", () => {
  function JsCall(props: { callee: string; args: Children[] }) {
    const args = Symbol("args");
    const last = Symbol("last");
    return (
      <>
        {props.callee}
        <layoutChoice
          alternatives={[
            { [args]: "flat" },
            { [args]: "flat", [last]: "break" },
            { [args]: "break" },
          ]}
        >
          <Args args={props.args} id={args} last={last} />
        </layoutChoice>
      </>
    );
  }
  const arrow = (
    <>
      {"() => {"}
      <indent>
        <hardline />
        {"body();"}
      </indent>
      <hardline />
      {"}"}
    </>
  );

  it("takes the first alternative whose first line fits", () => {
    expect(
      <>
        <JsCall callee="foo" args={["a", arrow]} />
        {";"}
      </>,
    ).toRenderTo(
      `
        foo(a, () => {
          body();
        });
      `,
      { printWidth: 80, tabWidth: 2 },
    );
  });

  it("falls back to the last alternative", () => {
    expect(
      <>
        <JsCall callee="foo" args={["aaaaaaaaaaaaaaa", arrow]} />
        {";"}
      </>,
    ).toRenderTo(
      `
        foo(
          aaaaaaaaaaaaaaa,
          () => {
            body();
          },
        );
      `,
      { printWidth: 20, tabWidth: 2 },
    );
  });

  it("stays flat when everything fits", () => {
    expect(
      <>
        <JsCall callee="foo" args={["a", "b"]} />
        {";"}
      </>,
    ).toRenderTo(`foo(a, b);`, { printWidth: 80, tabWidth: 2 });
  });
});

describe("layoutChoice: tokens tied to the chosen alternative", () => {
  /** A match arm: `pat => body,` or `pat => {` body `}` on its own lines. */
  function Arm(props: { pattern: string; body: Children }) {
    const wrap = Symbol("wrap");
    const rule: LayoutChoiceRule = (layout) => {
      const same = layout(0);
      return same.viable && same.fits ? 0 : 1;
    };
    return (
      <layoutChoice
        alternatives={[{ [wrap]: "flat" }, { [wrap]: "break" }]}
        rule={rule}
      >
        {props.pattern}
        {" =>"}
        <group id={wrap}>
          <ifBreak flatContents=" ">{" {"}</ifBreak>
          <indent>
            <softline />
            {props.body}
          </indent>
          <softline />
          <ifBreak flatContents=",">{"}"}</ifBreak>
        </group>
      </layoutChoice>
    );
  }

  it("prints the tokens of the chosen alternative", () => {
    expect(
      <Body>
        {[
          <Arm pattern="A" body="short" />,
          <Arm pattern="B" body={"x".repeat(91)} />,
        ]}
      </Body>,
    ).toRenderTo(
      `
        fn f() {
            A => short,
            B => {
                ${"x".repeat(91)}
            }
        }
      `,
      RUST,
    );
  });

  it("publishes the chosen mode to an ifBreak after the choice", () => {
    const g = Symbol("g");
    const breakIt: LayoutChoiceRule = () => 1;
    expect(
      <>
        <layoutChoice
          alternatives={[{ [g]: "flat" }, { [g]: "break" }]}
          rule={breakIt}
        >
          <group id={g}>
            {"a"}
            <line />
            {"b"}
          </group>
        </layoutChoice>
        <ifBreak groupId={g} flatContents=" (flat)">
          {" (broken)"}
        </ifBreak>
      </>,
    ).toRenderTo(
      `
        a
        b (broken)
      `,
    );
  });
});

describe("layoutChoice: what a rule sees", () => {
  it("reports each alternative's layout at the choice's position", () => {
    const g = Symbol("g");
    const seen: LayoutChoiceResult[] = [];
    const record: LayoutChoiceRule = (layout) => {
      seen.push(layout(0), layout(1));
      return 0;
    };
    print(
      <>
        {"xx "}
        <layoutChoice
          alternatives={[{ [g]: "flat" }, { [g]: "break" }]}
          rule={record}
        >
          <group id={g}>
            {"aaa("}
            <indent>
              <softline />
              {"b"}
            </indent>
            <softline />
            {")"}
          </group>
        </layoutChoice>
        {";"}
      </>,
      { printWidth: 80, tabWidth: 2 },
    );
    expect(
      seen.map((l) => ({ ...l, text: l.text, lineTexts: l.lineTexts })),
    ).toEqual([
      {
        viable: true,
        fits: true,
        firstLineFits: true,
        lines: 1,
        firstLineWidth: 6,
        lastLineWidth: 9,
        firstLineEnd: ")",
        text: "aaa(b)",
        lineTexts: ["aaa(b)"],
      },
      {
        viable: true,
        fits: true,
        firstLineFits: true,
        lines: 3,
        firstLineWidth: 4,
        lastLineWidth: 1,
        firstLineEnd: "(",
        text: "aaa(\n  b\n)",
        lineTexts: ["aaa(", "  b", ")"],
      },
    ]);
  });

  it("counts the text after the choice in `fits`", () => {
    const g = Symbol("g");
    let fitsFlat: boolean | undefined;
    const record: LayoutChoiceRule = (layout) => {
      fitsFlat = layout(0).fits;
      return 0;
    };
    print(
      <>
        <layoutChoice
          alternatives={[{ [g]: "flat" }, { [g]: "break" }]}
          rule={record}
        >
          <group id={g}>
            {"aaaa"}
            <line />
            {"bbbb"}
          </group>
        </layoutChoice>
        {"ccc"}
        <line />
        {"d"}
      </>,
      { printWidth: 10, tabWidth: 2 },
    );
    // "aaaa bbbb" is 9 wide; with "ccc" up to the next line break it is 12.
    expect(fitsFlat).toBe(false);
  });

  it("marks an alternative whose flat group would break as not viable", () => {
    const g = Symbol("g");
    let viable: boolean | undefined;
    const record: LayoutChoiceRule = (layout) => {
      viable = layout(0).viable;
      return 1;
    };
    print(
      <layoutChoice
        alternatives={[{ [g]: "flat" }, { [g]: "break" }]}
        rule={record}
      >
        <group id={g}>
          {"a"}
          <hardline />
          {"b"}
        </group>
      </layoutChoice>,
      { printWidth: 80, tabWidth: 2 },
    );
    expect(viable).toBe(false);
  });

  it("rejects a rule that returns an index out of range", () => {
    const g = Symbol("g");
    expect(() =>
      print(
        <layoutChoice alternatives={[{ [g]: "flat" }]} rule={() => 3}>
          <group id={g}>{"a"}</group>
        </layoutChoice>,
        { printWidth: 80, tabWidth: 2 },
      ),
    ).toThrow(/rule returned 3/);
  });
});

describe("layoutChoice: rendering and cost", () => {
  it("renders its children once", () => {
    let renders = 0;
    function Counted() {
      renders++;
      return "x";
    }
    const g = Symbol("g");
    print(
      <layoutChoice
        alternatives={[{ [g]: "flat" }, { [g]: "break" }]}
        rule={(layout) => (layout(0), layout(1), 1)}
      >
        <group id={g}>
          <Counted />
          <line />
          <Counted />
        </group>
      </layoutChoice>,
      { printWidth: 80, tabWidth: 2 },
    );
    expect(renders).toBe(2);
  });

  it("prints the same as before when no choice is used", () => {
    const result = print(
      <group>
        {"a"}
        <line />
        {"b"}
      </group>,
      { printWidth: 80, tabWidth: 2 },
    );
    expect(result.formatted).toBe("a b");
    expect(result.choiceStats).toEqual({ choices: 0, trials: 0, reuses: 0 });
  });

  /**
   * rustfmt's slow case: a call whose last argument is a closure whose body
   * is a chain on another such call. rustfmt doubles its time with each
   * level. Here each level can reach the ones below it at one more
   * indentation, and the cache lays a choice out once per indentation, so
   * the trials grow with the square of the depth.
   */
  function level(i: number, depth: number): Children {
    if (i === depth) {
      return (
        <Chain
          root="x"
          links={[]}
          lastMethod=".m1"
          lastArgs={["bbbbbbbbbbbbbbbbbbbb"]}
        />
      );
    }
    return (
      <Call
        callee={`g${i}`}
        hug
        args={[
          "aaaaaaaaaaaaaaaaaaaa",
          <Closure params="y">{[level(i + 1, depth)]}</Closure>,
        ]}
      />
    );
  }

  function nested(depth: number): Children {
    return <Body>{[<Let name="v">{level(0, depth)}</Let>]}</Body>;
  }

  it.each([8, 16, 32, 64, 128])(
    "lays out %i levels with trials quadratic in depth",
    (depth) => {
      const { choiceStats } = print(nested(depth));
      expect(choiceStats.trials).toBeLessThanOrEqual(1.5 * (depth + 2) ** 2);
    },
  );
});
