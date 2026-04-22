import { Output, refkey } from "@alloy-js/core";
import "@alloy-js/core/testing";
import { d } from "@alloy-js/core/testing";
import { describe, expect, it } from "vitest";

import {
  Attribute,
  CrateDirectory,
  EnumDeclaration,
  EnumVariant,
  SourceFile,
} from "../src/components/index.js";
import { useRustModuleScope } from "../src/scopes/index.js";
import { NamedTypeSymbol } from "../src/symbols/named-type-symbol.js";
import { checkRustfmtAllEditions } from "./rustfmt.js";
import { toSourceText } from "./utils.js";

function EnumKindProbe(props: { name: string }) {
  const scope = useRustModuleScope();
  for (const symbol of scope.types) {
    if (symbol instanceof NamedTypeSymbol && symbol.name === props.name) {
      return symbol.typeKind;
    }
  }

  return "missing";
}

function EnumVisibilityProbe(props: { name: string }) {
  const scope = useRustModuleScope();
  for (const symbol of scope.types) {
    if (symbol instanceof NamedTypeSymbol && symbol.name === props.name) {
      return symbol.visibility ?? "none";
    }
  }

  return "missing";
}

describe("EnumDeclaration", () => {
  it("renders empty enum", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Foo" />
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`enum Foo {}`);
  });

  it("renders pub enum", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Foo" pub={true} />
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`pub enum Foo {}`);
  });

  it("renders pub(super) enum", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Foo" pub="super" />
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`pub(super) enum Foo {}`);
  });

  it("renders derives and attributes", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration
              name="Foo"
              attributes={["repr(u8)"]}
              derives={["Debug", "Clone"]}
            />
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      #[repr(u8)]
      #[derive(Debug, Clone)]
      enum Foo {}
    `);
  });

  it("keeps a short derive list flat", () => {
    const source = toSourceText(
      <EnumDeclaration name="Foo" derives={["Debug", "Clone", "PartialEq"]} />,
    );

    expect(source).toEqual(d`
      #[derive(Debug, Clone, PartialEq)]
      enum Foo {}
    `);
    expect(() => checkRustfmtAllEditions(source)).not.toThrow();
  });

  it("wraps a long derive list one-per-line with a trailing comma", () => {
    const source = toSourceText(
      <EnumDeclaration
        name="MyEnum"
        pub={true}
        derives={[
          "Clone",
          "Debug",
          "PartialEq",
          "Eq",
          "Hash",
          "PartialOrd",
          "Ord",
          "Default",
          "Serialize",
          "Deserialize",
          "Something",
          "Another",
        ]}
      />,
    );

    expect(source).toEqual(d`
      #[derive(
          Clone,
          Debug,
          PartialEq,
          Eq,
          Hash,
          PartialOrd,
          Ord,
          Default,
          Serialize,
          Deserialize,
          Something,
          Another,
      )]
      pub enum MyEnum {}
    `);
    expect(() => checkRustfmtAllEditions(source)).not.toThrow();
  });

  it("renders enum doc comment", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Foo" doc="Represents status." />
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      /// Represents status.
      enum Foo {}
    `);
  });

  it("renders type parameters", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration
              name="Result"
              typeParameters={[{ name: "T" }, { name: "E" }]}
            />
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`enum Result<T, E> {}`);
  });

  it("creates a NamedTypeSymbol with enum typeKind", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Status" />
            <hbr />
            <EnumKindProbe name="Status" />
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      enum Status {}

      enum
    `);
  });

  it("applies pub visibility on enum symbols", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Status" pub={true} />
            <hbr />
            <EnumVisibilityProbe name="Status" />
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      pub enum Status {}

      pub
    `);
  });
});

describe("EnumVariant", () => {
  it("renders unit variant", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Status">
              <EnumVariant name="Pending" />
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      enum Status {
          Pending,
      }
    `);
  });

  it("renders a unit variant's discriminant", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Priority" attributes={[<Attribute name="repr" args="i32" />]}>
              <EnumVariant name="Low" discriminant={1} />
              <EnumVariant name="Below" discriminant={-2147483648} />
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      #[repr(i32)]
      enum Priority {
          Low = 1,
          Below = -2147483648,
      }
    `);
  });

  it("renders tuple variant", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Message">
              <EnumVariant name="Text" fields={["String", "i32"]} />
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      enum Message {
          Text(String, i32),
      }
    `);
  });

  it("renders tuple variant from children when kind is tuple", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Message">
              <EnumVariant name="Text" kind="tuple">
                {"String"}
              </EnumVariant>
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      enum Message {
          Text(String),
      }
    `);
  });

  it("renders struct variant with fields", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Message">
              <EnumVariant name="Data" kind="struct">
                {"id: u64"}
                {"payload: String"}
              </EnumVariant>
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
        enum Message {
            Data { id: u64, payload: String },
        }
    `);
  });

  it("renders doc comment above variant", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Status">
              <EnumVariant name="Pending" doc="Waiting for processing." />
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      enum Status {
          /// Waiting for processing.
          Pending,
      }
    `);
  });

  it("renders mixed variant kinds", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Event" pub={true}>
              <EnumVariant name="Ready" />
              <EnumVariant name="Data" kind="tuple" fields={["String"]} />
              <EnumVariant name="Error" kind="struct">
                {"code: u32"}
                {"message: String"}
              </EnumVariant>
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
        pub enum Event {
            Ready,
            Data(String),
            Error { code: u32, message: String },
        }
    `);
  });

  it("resolves variant references by refkey", () => {
    const pending = refkey("variant-pending");

    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Status">
              <EnumVariant name="Pending" refkey={pending} />
            </EnumDeclaration>
            <hbr />
            {pending}
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      enum Status {
          Pending,
      }

      Status::Pending
    `);
  });

  it("renders attributes on enum variant", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Status">
              <EnumVariant
                name="Active"
                attributes={[<Attribute name="deprecated" />]}
              />
              <EnumVariant name="Inactive" />
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      enum Status {
          #[deprecated]
          Active,
          Inactive,
      }
    `);
  });

  it("renders attributes with doc on enum variant", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Color">
              <EnumVariant
                name="Red"
                doc="The red color."
                attributes={[
                  <Attribute name="serde" args={'rename = "red"'} />,
                ]}
              />
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      enum Color {
          /// The red color.
          #[serde(rename = "red")]
          Red,
      }
    `);
  });

  it("wraps a long tuple variant across lines with a trailing comma", () => {
    const source = toSourceText(
      <EnumDeclaration name="Payload">
        <EnumVariant
          name="Bytes"
          fields={[
            "AnExtremelyLongTypeNameOne",
            "AnExtremelyLongTypeNameTwo",
            "AnExtremelyLongTypeNameThree",
            "AnExtremelyLongTypeNameFour",
          ]}
        />
      </EnumDeclaration>,
    );

    expect(source).toEqual(d`
      enum Payload {
          Bytes(
              AnExtremelyLongTypeNameOne,
              AnExtremelyLongTypeNameTwo,
              AnExtremelyLongTypeNameThree,
              AnExtremelyLongTypeNameFour,
          ),
      }
    `);
    expect(() => checkRustfmtAllEditions(source)).not.toThrow();
  });

  it("renders unit, tuple, and struct variants rustfmt-conformantly", () => {
    const source = toSourceText(
      <EnumDeclaration name="Event">
        <EnumVariant name="Ready" />
        <EnumVariant name="Data" kind="tuple" fields={["String"]} />
        <EnumVariant name="Error" kind="struct">
          {"code: u32"}
          {"message: String"}
        </EnumVariant>
      </EnumDeclaration>,
    );

    expect(source).toEqual(d`
      enum Event {
          Ready,
          Data(String),
          Error { code: u32, message: String },
      }
    `);
    expect(() => checkRustfmtAllEditions(source)).not.toThrow();
  });

  it("breaks a struct variant when the flat body exceeds struct_variant_width", () => {
    const source = toSourceText(
      <EnumDeclaration name="Message">
        <EnumVariant name="Data" kind="struct">
          {"id: u64"}
          {"name: String"}
          {"description: String"}
        </EnumVariant>
      </EnumDeclaration>,
    );

    expect(source).toEqual(d`
      enum Message {
          Data {
              id: u64,
              name: String,
              description: String,
          },
      }
    `);
    expect(() => checkRustfmtAllEditions(source)).not.toThrow();
  });

  it("renders attributes on tuple variant", () => {
    expect(
      <Output>
        <CrateDirectory name="my_crate">
          <SourceFile path="lib.rs">
            <EnumDeclaration name="Message">
              <EnumVariant
                name="Data"
                fields={["Vec<u8>"]}
                attributes={[<Attribute name="allow" args="dead_code" />]}
              />
            </EnumDeclaration>
          </SourceFile>
        </CrateDirectory>
      </Output>,
    ).toRenderTo(d`
      enum Message {
          #[allow(dead_code)]
          Data(Vec<u8>),
      }
    `);
  });
});
