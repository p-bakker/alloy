import { describe, expect, it } from "vitest";

import {
  type Children,
  For,
  isComponentCreator,
  List,
  listItems,
  printTree,
  reactive,
  ref,
  renderTree,
} from "../../src/index.js";
import { flushJobs } from "../../src/scheduler.js";

function ParameterList(props: { children: Children }) {
  const items = listItems(() => props.children, { preserveFragments: true });
  return (
    <group>
      {"("}
      <indent>
        <sbr />
        <For each={items} comma line>
          {(item) => item}
        </For>
        <ifBreak>,</ifBreak>
      </indent>
      <sbr />
      {")"}
    </group>
  );
}

describe("a list component that places its own separators", () => {
  it("punctuates items from literals and several loops", () => {
    expect(
      <ParameterList>
        {"a"}
        <For each={["b", "c"]}>{(item) => item}</For>
        <For each={["d"]}>{(item) => item}</For>
      </ParameterList>,
    ).toRenderTo("(a, b, c, d)");
  });

  it("puts the break-only trailing comma after the last item of the last loop", () => {
    expect(
      <ParameterList>
        {"alpha"}
        <For each={["beta", "gamma"]}>{(item) => item}</For>
      </ParameterList>,
    ).toRenderTo(
      `
      (
        alpha,
        beta,
        gamma,
      )
    `,
      { printWidth: 12 },
    );
  });
});

function Rest(props: { name: string }) {
  return `..${props.name}`;
}

/**
 * A parenthesised list with the trailing-comma rules that depend on the
 * items: always one after a single item, none after a `Rest` item, and
 * otherwise one only when the list breaks.
 */
function TupleList(props: { children: Children }) {
  const items = listItems(() => props.children, { preserveFragments: true });
  const trailingComma = () => {
    const all = items();
    if (all.length === 1) return ",";
    if (isComponentCreator(all[all.length - 1], Rest)) return undefined;
    return <ifBreak>,</ifBreak>;
  };
  return (
    <group>
      {"("}
      <indent>
        <sbr />
        <For each={items} comma line>
          {(item) => item}
        </For>
        {trailingComma}
      </indent>
      <sbr />
      {")"}
    </group>
  );
}

describe("a list component that decides by kind, index or count", () => {
  it("sees a single item from a loop as one item", () => {
    expect(
      <TupleList>
        <For each={["a"]}>{(item) => item}</For>
      </TupleList>,
    ).toRenderTo("(a,)");
  });

  it("counts the items of a loop", () => {
    expect(
      <TupleList>
        <For each={["a", "b"]}>{(item) => item}</For>
      </TupleList>,
    ).toRenderTo("(a, b)");
  });

  it("sees the kind of the last item, after a loop", () => {
    expect(
      <TupleList>
        <For each={["alpha", "beta"]}>{(item) => item}</For>
        <Rest name="rest" />
      </TupleList>,
    ).toRenderTo(
      `
      (
        alpha,
        beta,
        ..rest
      )
    `,
      { printWidth: 12 },
    );
  });

  it("decides again when a loop changes", () => {
    const names = reactive(["a"]);
    const tree = renderTree(
      <TupleList>
        <For each={names}>{(item) => item}</For>
      </TupleList>,
    );
    expect(printTree(tree)).toBe("(a,)");
    names.push("b");
    flushJobs();
    expect(printTree(tree)).toBe("(a, b)");
  });
});

describe("collecting children", () => {
  it("keeps fragments whole with preserveFragments, as <List> does", () => {
    expect(
      <List comma space>
        <>a {"x"}</>
        <For each={["b"]}>{(item) => <>{item} y</>}</For>
      </List>,
    ).toRenderTo("a x, b y");
  });
});

describe("collecting children without preserveFragments", () => {
  function Items(props: { children: Children }) {
    const items = listItems(() => props.children);
    return (
      <For each={items} comma space>
        {(item) => item}
      </For>
    );
  }

  it("spreads an array from an {expression} among literal children", () => {
    expect(
      <Items>
        {"a"}
        {["b", "c"].map((x) => x)}
      </Items>,
    ).toRenderTo("a, b, c");
  });

  it("keeps an {expression} inside a loop's result reactive", () => {
    const suffix = ref("?");
    const tree = renderTree(
      <Items>
        <For each={["a", "b"]}>
          {(item) => (
            <>
              {item}
              {suffix.value}
            </>
          )}
        </For>
      </Items>,
    );
    expect(printTree(tree)).toBe("a, ?, b, ?");
    suffix.value = "!";
    flushJobs();
    expect(printTree(tree)).toBe("a, !, b, !");
  });
});
