import {
  Scope,
  SourceDirectory,
  createScope,
  isComponentCreator,
  type Children,
} from "@alloy-js/core";

import type { CrateContextValue } from "../context/crate-context.js";
import { CrateContext } from "../context/crate-context.js";
import {
  RustCrateScope,
  type CrateDependency,
} from "../scopes/rust-crate-scope.js";
import { CargoTomlFile } from "./cargo-toml-file.js";

export interface CrateDirectoryProps {
  name: string;
  version?: string;
  edition?: string;
  crateType?: "lib" | "bin";
  sourcePath?: string;
  noStd?: boolean;
  dependencies?: Record<string, CrateDependency>;
  includeCargoToml?: boolean;
  children?: Children;
}

export function CrateDirectory(props: CrateDirectoryProps) {
  // Builtin refkeys create their symbols on first use; under #![no_std] the
  // resolver rewrites imports from the symbol's own canonicalCrate.
  const scope = createScope(RustCrateScope, props.name, props.version);
  const sourcePath = props.sourcePath ?? "src";
  const context: CrateContextValue = {
    scope,
    name: props.name,
    version: props.version,
    edition: props.edition ?? "2021",
    crateType: props.crateType ?? "lib",
    sourcePath,
    noStd: props.noStd ?? false,
  };

  const { rootChildren, sourceChildren } = partitionChildren(props.children);

  return (
    <SourceDirectory path=".">
      <Scope value={scope}>
        <CrateContext.Provider value={context}>
          {props.includeCargoToml ? (
            <CargoTomlFile
              name={props.name}
              version={props.version}
              edition={props.edition}
              dependencies={props.dependencies}
            />
          ) : null}
          {rootChildren}
          <SourceDirectory path={sourcePath}>{sourceChildren}</SourceDirectory>
        </CrateContext.Provider>
      </Scope>
    </SourceDirectory>
  );
}

function partitionChildren(children: Children | undefined): {
  rootChildren: Children[];
  sourceChildren: Children[];
} {
  const rootChildren: Children[] = [];
  const sourceChildren: Children[] = [];

  if (children === undefined || children === null) {
    return { rootChildren, sourceChildren };
  }

  const items = Array.isArray(children) ? children : [children];
  for (const child of items) {
    if (isComponentCreator(child, CargoTomlFile)) {
      rootChildren.push(child);
    } else {
      sourceChildren.push(child);
    }
  }

  return { rootChildren, sourceChildren };
}
