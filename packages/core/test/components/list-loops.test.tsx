import { describe, expect, it } from "vitest";

import {
  type Children,
  For,
  List,
  onCleanup,
  printTree,
  reactive,
  ref,
  renderTree,
  StatementList,
} from "../../src/index.js";
import { flushJobs } from "../../src/scheduler.js";

describe("a <For> among the children of a list", () => {
  it("is punctuated item by item", () => {
    expect(
      <List comma space>
        {"first"}
        <For each={["second", "third"]}>{(item) => item}</For>
      </List>,
    ).toRenderTo("first, second, third");
  });

  it("gives StatementList a semicolon on every statement", () => {
    expect(
      <StatementList>
        <For each={["a = 1", "b = 2"]}>{(item) => item}</For>
      </StatementList>,
    ).toRenderTo(`
      a = 1;
      b = 2;
    `);
  });

  it("places the ender after the last item across several loops", () => {
    expect(
      <List comma space ender="!">
        <For each={["a", "b"]}>{(item) => item}</For>
        {"c"}
        <For each={["d"]}>{(item) => item}</For>
      </List>,
    ).toRenderTo("a, b, c, d!");
  });

  it("places a break-only trailing comma after the last item across loops", () => {
    expect(
      <group>
        {"{"}
        <indent>
          <sbr />
          <List comma line ender={<ifBreak>,</ifBreak>}>
            <For each={["alpha", "beta"]}>{(item) => item}</For>
            <For each={["gamma"]}>{(item) => item}</For>
          </List>
        </indent>
        <sbr />
        {"}"}
      </group>,
    ).toRenderTo(
      `
      {
        alpha,
        beta,
        gamma,
      }
    `,
      { printWidth: 10 },
    );
  });

  it("spreads a loop returned by a loop's callback", () => {
    expect(
      <List comma space>
        <For each={[["a", "b"], ["c"]]}>
          {(group) => <For each={group}>{(item) => item}</For>}
        </For>
      </List>,
    ).toRenderTo("a, b, c");
  });

  it("spreads a nested <List> without separator props", () => {
    expect(
      <List comma space>
        {"x"}
        <List>
          <For each={["a", "b"]}>{(item) => item}</For>
          {"y"}
        </List>
      </List>,
    ).toRenderTo("x, a, b, y");
  });

  it("passes the index, and the key for a Map", () => {
    expect(
      <List comma space>
        <For each={["a", "b"]}>{(item, index) => `${index}:${item}`}</For>
        <For
          each={
            new Map([
              ["k", "v"],
              ["l", "w"],
            ])
          }
        >
          {(key, value, index) => `${index}:${key}=${value}`}
        </For>
      </List>,
    ).toRenderTo("0:a, 1:b, 0:k=v, 1:l=w");
  });

  it("honours skipFalsy", () => {
    expect(
      <List comma space>
        <For each={["a", undefined, "b"]} skipFalsy>
          {(item) => item}
        </For>
      </List>,
    ).toRenderTo("a, b");
  });

  it("keeps a fragment returned by the callback as one item", () => {
    expect(
      <List comma space>
        <For each={["a", "b"]}>{(item) => <>{item}: u32</>}</For>
      </List>,
    ).toRenderTo("a: u32, b: u32");
  });

  it("contributes no items when empty", () => {
    expect(
      <List comma space ender=";">
        <For each={[]}>{(item) => item}</For>
      </List>,
    ).toRenderTo("");
  });

  it("renders as before inside a default <List>", () => {
    expect(
      <List>
        {"a"}
        <For each={["b", "c"]}>{(item) => item}</For>
      </List>,
    ).toRenderTo(`
      a
      b
      c
    `);
  });
});

describe("what stays a single item", () => {
  it("a <For> that sets a separator prop keeps its own layout", () => {
    expect(
      <List comma space>
        {"x"}
        <For each={["a", "b"]} joiner="|">
          {(item) => item}
        </For>
      </List>,
    ).toRenderTo("x, a|b");
  });

  it("a <List> that sets a separator prop keeps its own layout", () => {
    expect(
      <List comma space>
        {"x"}
        <List joiner="|">
          {"a"}
          {"b"}
        </List>
      </List>,
    ).toRenderTo("x, a|b");
  });

  it("a component that renders a <For> falls back to the loop's own joiner", () => {
    function Wrapper(props: { each: string[] }) {
      return <For each={props.each}>{(item) => item}</For>;
    }
    expect(
      <List comma space>
        {"x"}
        <Wrapper each={["a", "b"]} />
      </List>,
    ).toRenderTo(`
      x, a
      b
    `);
  });

  it("a <For> inside a fragment stays inside that item", () => {
    expect(
      <List comma space>
        {"x"}
        <>
          {"y: "}
          <For each={["a", "b"]} space>
            {(item) => item}
          </For>
        </>
      </List>,
    ).toRenderTo("x, y: a b");
  });

  it("a separator written into the item is kept, so it appears twice", () => {
    expect(
      <List comma space>
        <For each={["a", "b"]}>{(item) => <>{item},</>}</For>
      </List>,
    ).toRenderTo("a,, b,");
  });
});

describe("reactive updates", () => {
  it("follows additions, removals and replacements", () => {
    const items = reactive(["a", "b"]);
    const tree = renderTree(
      <List comma space>
        {"first"}
        <For each={items}>{(item) => item}</For>
        {"last"}
      </List>,
    );
    expect(printTree(tree)).toBe("first, a, b, last");

    items.push("c");
    flushJobs();
    expect(printTree(tree)).toBe("first, a, b, c, last");

    items.splice(0, 1);
    flushJobs();
    expect(printTree(tree)).toBe("first, b, c, last");

    items[0] = "z";
    flushJobs();
    expect(printTree(tree)).toBe("first, z, c, last");

    items.length = 0;
    flushJobs();
    expect(printTree(tree)).toBe("first, last");
  });

  it("follows an `each` held in a ref", () => {
    const items = ref(["a"]);
    const tree = renderTree(
      <List comma space>
        <For each={items}>{(item) => item}</For>
      </List>,
    );
    expect(printTree(tree)).toBe("a");
    items.value = ["a", "b"];
    flushJobs();
    expect(printTree(tree)).toBe("a, b");
  });

  it("follows a nested loop's `each`", () => {
    const inner = reactive(["b"]);
    const tree = renderTree(
      <List comma space>
        {"a"}
        <For each={[inner]}>
          {(group) => <For each={group}>{(i) => i}</For>}
        </For>
      </List>,
    );
    expect(printTree(tree)).toBe("a, b");
    inner.push("c");
    flushJobs();
    expect(printTree(tree)).toBe("a, b, c");
  });

  it("does not re-render items that did not change", () => {
    const rendered: string[] = [];
    function Item(props: { name: string }) {
      rendered.push(props.name);
      return props.name;
    }
    const items = reactive(["a", "b"]);
    const tree = renderTree(
      <List comma space>
        <Item name="first" />
        <For each={items}>{(item) => <Item name={item} />}</For>
      </List>,
    );
    expect(rendered).toEqual(["first", "a", "b"]);

    items.push("c");
    flushJobs();
    expect(printTree(tree)).toBe("first, a, b, c");
    expect(rendered).toEqual(["first", "a", "b", "c"]);
  });

  it("cleans up an item when it is removed", () => {
    const removed: string[] = [];
    function Item(props: { name: string }) {
      onCleanup(() => removed.push(props.name));
      return props.name;
    }
    const items = reactive(["a", "b"]);
    renderTree(
      <List comma space>
        <For each={items}>{(item) => <Item name={item} />}</For>
      </List>,
    );
    items.pop();
    flushJobs();
    expect(removed).toEqual(["b"]);
  });

  it("shows an item's separator once its text arrives, and hides it again", () => {
    const late = ref("");
    const tree = renderTree(
      <List comma space>
        {"a"}
        <For each={["b"]}>{() => <group>{late}</group>}</For>
        {"c"}
      </List>,
    );
    expect(printTree(tree)).toBe("a, c");

    late.value = "b";
    flushJobs();
    expect(printTree(tree)).toBe("a, b, c");

    late.value = "";
    flushJobs();
    expect(printTree(tree)).toBe("a, c");
  });

  it("re-collects when a conditional child appears", () => {
    const show = ref(false);
    const tree = renderTree(
      <List comma space>
        {show.value && "x"}
        <For each={["a", "b"]}>{(item) => item as Children}</For>
      </List>,
    );
    expect(printTree(tree)).toBe("a, b");
    show.value = true;
    flushJobs();
    expect(printTree(tree)).toBe("x, a, b");
  });
});

describe("an {expression} among the children", () => {
  it("updates in place without re-rendering its siblings", () => {
    const value = ref("x");
    const rendered: string[] = [];
    function Item(props: { name: string }) {
      rendered.push(props.name);
      return props.name;
    }
    const tree = renderTree(
      <List comma space>
        <Item name="a" />
        {value.value}
        <Item name="b" />
      </List>,
    );
    expect(printTree(tree)).toBe("a, x, b");
    value.value = "y";
    flushJobs();
    expect(printTree(tree)).toBe("a, y, b");
    expect(rendered).toEqual(["a", "b"]);
  });

  it("does not loop when its value depends on a sibling having rendered", () => {
    const declared = ref(0);
    let renders = 0;
    function Declare() {
      renders++;
      declared.value++;
      onCleanup(() => declared.value--);
      return "decl";
    }
    const tree = renderTree(
      <List comma space>
        <Declare />
        {declared.value > 0 ? "resolved" : "pending"}
      </List>,
    );
    expect(printTree(tree)).toBe("decl, resolved");
    expect(renders).toBe(1);
  });

  it("spreads the items of a <For> it evaluates to", () => {
    const show = ref(true);
    const tree = renderTree(
      <List comma space>
        {"a"}
        {show.value && <For each={["b", "c"]}>{(item) => item}</For>}
      </List>,
    );
    expect(printTree(tree)).toBe("a, b, c");
    show.value = false;
    flushJobs();
    expect(printTree(tree)).toBe("a");
  });

  it("keeps an array it evaluates to as one item", () => {
    const yes = true;
    expect(
      <List comma space>
        {"a"}
        {yes && <>b {"x"}</>}
      </List>,
    ).toRenderTo("a, b x");
  });
});
