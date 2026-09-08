import { describe, expect, it } from "vitest";

import { For, Output, SourceFile } from "../../src/index.js";

describe("group", () => {
  it("breaks when shouldBreak is passed", () => {
    expect(
      <group shouldBreak>
        hi
        <sbr />
        bye
      </group>,
    ).toRenderTo(
      `
        hi
        bye
      `,
    );
  });
});

describe("group with max", () => {
  it("breaks when the flat form exceeds max even if it fits in printWidth", () => {
    expect(
      <group max={10}>
        1234567890
        <sbr />
        1234567890
      </group>,
    ).toRenderTo(
      `
        1234567890
        1234567890
      `,
      { printWidth: 80 },
    );
  });

  it("behaves like <group> when max equals printWidth", () => {
    expect(
      <group max={25}>
        1234567890
        <softline />
        1234567890
      </group>,
    ).toRenderTo(`12345678901234567890`, { printWidth: 25 });
    expect(
      <group max={15}>
        1234567890
        <softline />
        1234567890
      </group>,
    ).toRenderTo(
      `
        1234567890
        1234567890
      `,
      { printWidth: 15 },
    );
  });

  it("keeps the flat form when within max and printWidth", () => {
    expect(
      <group max={30}>
        1234567890
        <softline />
        1234567890
      </group>,
    ).toRenderTo(`12345678901234567890`, { printWidth: 80 });
  });

  it("always breaks when the subtree contains a hard line", () => {
    expect(
      <group max={1000}>
        a
        <hardline />b
      </group>,
    ).toRenderTo(
      `
        a
        b
      `,
      { printWidth: 80 },
    );
  });

  it("composes: inner threshold is independent of the outer", () => {
    // Outer max is generous (flat form fits) so the outer doesn't force a
    // break. The inner max is tight, so the inner forces its own break.
    expect(
      <group max={100}>
        outer(
        <group max={10}>
          1234567890
          <softline />
          1234567890
        </group>
        )
      </group>,
    ).toRenderTo(
      `
        outer(1234567890
        1234567890)
      `,
      { printWidth: 80 },
    );
  });

  it("composes: tight outer breaks without forcing an unrelated inner", () => {
    // Inner fits within its own max, so it stays flat. Outer flat form
    // exceeds its max, so the outer breaks around the inner.
    expect(
      <group max={5}>
        before
        <sbr />
        <group max={100}>
          ab
          <softline />
          cd
        </group>
        <sbr />
        after
      </group>,
    ).toRenderTo(
      `
        before
        abcd
        after
      `,
      { printWidth: 80 },
    );
  });

  it("forces a break when shouldBreak is explicitly set", () => {
    expect(
      <group max={1000} shouldBreak>
        hi
        <sbr />
        bye
      </group>,
    ).toRenderTo(
      `
        hi
        bye
      `,
    );
  });

  it("stays flat once an enclosing break makes room for it", () => {
    // The flat outer is 33 columns, so the outer breaks at its own sbrs.
    // On its own line the inner is 20 columns: within max and printWidth.
    expect(
      <group>
        before
        <sbr />
        <group max={30}>
          1234567890
          <softline />
          1234567890
        </group>
        <sbr />
        after
      </group>,
    ).toRenderTo(
      `
        before
        12345678901234567890
        after
      `,
      { printWidth: 25 },
    );
  });

  it("breaks when within max but not within the line", () => {
    // Same tree at printWidth 15: the inner is within max but 20 columns
    // do not fit even on a line of its own, so it breaks like any group.
    expect(
      <group>
        before
        <sbr />
        <group max={30}>
          1234567890
          <softline />
          1234567890
        </group>
        <sbr />
        after
      </group>,
    ).toRenderTo(
      `
        before
        1234567890
        1234567890
        after
      `,
      { printWidth: 15 },
    );
  });

  it("counts a nested group past its max as broken", () => {
    // The outer's flat form is 22 columns, within its max of 100, but it
    // contains a group that will break, so the flat form cannot happen.
    expect(
      <group max={100}>
        a
        <sbr />
        <group max={10}>
          1234567890
          <softline />
          1234567890
        </group>
        <sbr />b
      </group>,
    ).toRenderTo(
      `
        a
        1234567890
        1234567890
        b
      `,
      { printWidth: 80 },
    );
  });

  it("a value past its max breaks internally and leaves the assignment flat", () => {
    // The fluid assignment pattern: a group holding only an indented line
    // decides whether the value moves to the next line, and the value is
    // wrapped in indentIfBreak keyed to that group. The value's first line
    // still fits the print width, so the assignment stays on one line.
    const gid = Symbol("assign");
    expect(
      <group>
        {"let v ="}
        <group id={gid}>
          <indent>
            <line />
          </indent>
        </group>
        <indentIfBreak groupId={gid}>
          <group max={5}>
            {"call("}
            <indent>
              <softline />
              {"aaa,"}
              <line />
              {"bbb,"}
            </indent>
            <softline />
            {")"}
          </group>
        </indentIfBreak>
        {";"}
      </group>,
    ).toRenderTo(
      `
        let v = call(
          aaa,
          bbb,
        );
      `,
      { printWidth: 30 },
    );
  });

  it("never lets max push a line past printWidth", () => {
    expect(
      <group max={100}>
        1234567890
        <softline />
        1234567890
      </group>,
    ).toRenderTo(
      `
        1234567890
        1234567890
      `,
      { printWidth: 5 },
    );
  });

  it("prints 30 nested max groups", () => {
    // Without the per-print memo this is 2^30 measurements, and the test
    // fails on the timeout.
    let el = (
      <group max={100}>
        a<softline />b
      </group>
    );
    for (let i = 0; i < 30; i++) {
      el = (
        <group max={100}>
          {"("}
          {el}
          <softline />
          {")"}
        </group>
      );
    }
    expect(el).toRenderTo("(".repeat(30) + "ab" + ")".repeat(30), {
      printWidth: 100,
    });
  });

  it("publishes a broken mode under `id` for a later <ifBreak>", () => {
    const id = Symbol();
    expect(
      <>
        <group id={id} max={5}>
          {"aaa"}
          <br />
          {"bbb"}
        </group>
        <ifBreak groupId={id} flatContents={" flat"}>
          {" broken"}
        </ifBreak>
      </>,
    ).toRenderTo(`aaa\nbbb broken`);
  });

  it("publishes a flat mode under `id` for a later <ifBreak>", () => {
    const id = Symbol();
    expect(
      <>
        <group id={id} max={20}>
          {"aaa"}
          <br />
          {"bbb"}
        </group>
        <ifBreak groupId={id} flatContents={" flat"}>
          {" broken"}
        </ifBreak>
      </>,
    ).toRenderTo(`aaa bbb flat`);
  });
});

describe("indent", () => {
  it("indents its children", () => {
    expect(
      <>
        a
        <indent>
          <hardline />b
        </indent>
      </>,
    ).toRenderTo(`
      a
        b
    `);
  });
});

describe("dedent and markAsRoot", () => {
  it("dedents its children", () => {
    expect(
      <>
        base
        <indent>
          <hbr />a
          <dedent>
            <hardline />b
          </dedent>
        </indent>
      </>,
    ).toRenderTo(`
    base
      a
    b
    `);
  });
});

describe("dedentToRoot and setRoot", () => {
  it("dedents to the indent level marked by the root when not marked", () => {
    expect(
      <>
        base
        <indent>
          <hbr />a
          <dedentToRoot>
            <hbr />b
          </dedentToRoot>
        </indent>
      </>,
    ).toRenderTo(`
    base
      a
    b
    `);
  });
  it("dedents to the indent level marked by the root when marked", () => {
    expect(
      <>
        base
        <indent>
          <hbr />
          root
          <markAsRoot>
            <indent>
              <hbr />a
              <dedentToRoot>
                <hbr />b
              </dedentToRoot>
            </indent>
          </markAsRoot>
        </indent>
      </>,
    ).toRenderTo(`
    base
      root
        a
      b
    `);
  });
});

describe("softline", () => {
  it("breaks to to a new line when needed", () => {
    expect(
      <group>
        1234567890
        <softline />
        1234567890
      </group>,
    ).toRenderTo(`12345678901234567890`, { printWidth: 25 });
    expect(
      <group>
        1234567890
        <softline />
        1234567890
      </group>,
    ).toRenderTo(
      `
        1234567890
        1234567890
      `,
      { printWidth: 15 },
    );
    expect(
      <group>
        1234567890
        <sbr />
        1234567890
      </group>,
    ).toRenderTo(`12345678901234567890`, { printWidth: 25 });
    expect(
      <group>
        1234567890
        <sbr />
        1234567890
      </group>,
    ).toRenderTo(
      `
        1234567890
        1234567890
      `,
      { printWidth: 15 },
    );
  });
});

describe("hardline", () => {
  it("always breaks to a new line", () => {
    expect(
      <group>
        1234567890
        <hardline />
        1234567890
      </group>,
    ).toRenderTo(
      `
        1234567890
        1234567890
      `,
    );
    expect(
      <group>
        1234567890
        <hbr />
        1234567890
      </group>,
    ).toRenderTo(
      `
        1234567890
        1234567890
      `,
    );
  });
});

describe("line", () => {
  it("creates a new line when needed, is otherwise space", () => {
    expect(
      <group>
        1234567890
        <line />
        1234567890
      </group>,
    ).toRenderTo(`1234567890 1234567890`, { printWidth: 25 });
    expect(
      <group>
        1234567890
        <line />
        1234567890
      </group>,
    ).toRenderTo(
      `
        1234567890
        1234567890
      `,
      { printWidth: 15 },
    );
    expect(
      <group>
        1234567890
        <br />
        1234567890
      </group>,
    ).toRenderTo(`1234567890 1234567890`, { printWidth: 25 });
    expect(
      <group>
        1234567890
        <br />
        1234567890
      </group>,
    ).toRenderTo(
      `
        1234567890
        1234567890
      `,
      { printWidth: 15 },
    );
  });
});

describe("literalline", () => {
  it("always creates a new line", () => {
    expect(
      <>
        base
        <indent>
          <hbr />
          1234567890
          <literalline />
          1234567890
          <hbr />x
        </indent>
      </>,
    ).toRenderTo(
      `
        base
          1234567890
        1234567890
          x
      `,
    );
    expect(
      <>
        base
        <indent>
          <hbr />
          1234567890
          <lbr />
          1234567890
          <hbr />x
        </indent>
      </>,
    ).toRenderTo(
      `
        base
          1234567890
        1234567890
          x
      `,
    );
  });
});

describe("lineSuffix and lineSuffixBoundary", () => {
  it("adds a line suffix", () => {
    expect(
      <>
        hello<lineSuffix>// comment</lineSuffix> there
        <hbr />
        how<lineSuffix>// another comment</lineSuffix> are{" "}
        <lineSuffixBoundary />
        you
      </>,
    ).toRenderTo(
      `
        hello there// comment
        how are // another comment
        you
      `,
    );
  });
});

describe("breakParent", () => {
  it("breaks the parent group", () => {
    expect(
      <group>
        <breakParent />
        one
        <sbr />
        two
      </group>,
    ).toRenderTo(
      `
        one
        two
      `,
    );
  });
});

describe("ifBreak", () => {
  it("renders the children when broken", () => {
    expect(
      <group>
        <ifBreak flatContents="bye">hi</ifBreak>
      </group>,
    ).toRenderTo(`bye`);
  });

  it("renders the children when not broken", () => {
    expect(
      <group>
        <ifBreak flatContents="bye">hi</ifBreak>
        <breakParent />
      </group>,
    ).toRenderTo(`hi`);
  });

  it("renders flatContents that are elements", () => {
    function Foo() {
      return "Foo";
    }
    const contents = (
      <>
        <Foo />
        <Foo />
      </>
    );

    expect(
      <group>
        <ifBreak flatContents={contents}>hi</ifBreak>
      </group>,
    ).toRenderTo(`FooFoo`);
  });

  it("works with a group id", () => {
    const id = Symbol();
    expect(
      <>
        <group id={id}>
          a<hbr />b<hbr />
        </group>
        <ifBreak groupId={id}>c</ifBreak>
      </>,
    ).toRenderTo(`a\nb\nc`);
  });
});

describe("fill", () => {
  it("fills the group with its children", () => {
    const items = ["one", "two", "three", "four", "five", "six"];
    // place a <br /> after every item except the last
    const filledItems = items.map((item, index) => (
      <>
        {item}
        {index < items.length - 1 && <br />}
      </>
    ));

    expect(<fill>{filledItems}</fill>).toRenderTo(
      `one two three four\nfive six`,
      { printWidth: 20 },
    );
  });
});

describe("align", () => {
  it("aligns contents with a number of spaces", () => {
    expect(
      <>
        base
        <align width={4}>
          <hbr />
          hi
        </align>
      </>,
    ).toRenderTo(
      `
        base
            hi
      `,
    );
  });

  it("aligns contents with a string", () => {
    expect(
      <>
        base
        <align string="XXXX">
          <hbr />
          hi
        </align>
      </>,
    ).toRenderTo(
      `
        base
        XXXXhi
      `,
    );
  });
});

it("all works together", () => {
  const argCount = 2;
  const args = Array.from({ length: argCount }, (_, i) => `arg${i + 1}`);
  expect(
    <>
      <group>
        async function foo(
        <indent>
          <sbr />
          <For
            each={args}
            joiner={
              <>
                ,<br />
              </>
            }
          >
            {(arg) => <>{arg}: string</>}
          </For>
        </indent>
        <sbr />)
      </group>
      : void {"{"}
      <indent>
        <hbr />
        // function body
      </indent>
      <hbr />
      {"}"}
    </>,
  ).toRenderTo(
    `
    async function foo(arg1: string, arg2: string): void {
      // function body
    }
  `,
    { printWidth: 80 },
  );
});

it("formats based on the output component props", () => {
  const template = (
    <Output printWidth={5}>
      <SourceFile path="foo.txt" filetype="text/plain">
        <group>
          1<br />2<br />3<br />4<br />5<br />6
        </group>
      </SourceFile>
    </Output>
  );

  expect(template).toRenderTo(
    `
      1
      2
      3
      4
      5
      6
    `,
  );
});

it("formats based on the source file component props", () => {
  const template = (
    <Output>
      <SourceFile path="foo.txt" filetype="text/plain" printWidth={5}>
        <group>
          1<br />2<br />3<br />4<br />5<br />6
        </group>
      </SourceFile>
    </Output>
  );

  expect(template).toRenderTo(
    `
      1
      2
      3
      4
      5
      6
    `,
  );
});
