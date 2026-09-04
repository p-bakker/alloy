import type { SymbolCreator } from "@alloy-js/core";
import {
  createScope,
  createSymbol,
  getSymbolCreatorSymbol,
  refkey,
  REFKEYABLE,
  root,
  useBinder,
  type Binder,
  type Refkey,
  type RefkeyableObject,
} from "@alloy-js/core";

import {
  createTypeComponent,
  type TypeComponent,
} from "./components/type-ref.js";
import {
  createVariantComponent,
  type VariantComponent,
  type VariantShape,
} from "./components/variant.js";
import { RustCrateScope, RustModuleScope } from "./scopes/index.js";
import {
  FunctionSymbol,
  NamedTypeSymbol,
  RustOutputSymbol,
  type RustSymbolKind,
} from "./symbols/index.js";

export interface MemberDescriptor {
  kind: RustSymbolKind;
  name?: string;
  /** True for associated functions (no self receiver, called with `::`). */
  associated?: boolean;
  /** For `kind: "variant"`: unit / tuple / struct shape of the enum variant. */
  shape?: VariantShape;
  /** Cargo features required for this member to be available. */
  features?: readonly string[];
  metadata?: Record<string, unknown>;
}

export interface SymbolDescriptor {
  kind: RustSymbolKind;
  name?: string;
  /** Cargo features required for this symbol to be available. */
  features?: readonly string[];
  /**
   * For symbols re-exported from another crate (e.g. std re-exporting
   * alloc/core items): the origin crate name. Under `#![no_std]`, the
   * reference resolver swaps the emitted path from this crate to the
   * canonical one so the generated `use` compiles.
   */
  canonicalCrate?: string;
  metadata?: Record<string, unknown>;
  members?: Record<string, MemberDescriptor>;
}

/** An entry in `items` is either a root symbol or a submodule of symbols. */
export type CrateItem = SymbolDescriptor | Record<string, SymbolDescriptor>;

export interface CrateDescriptor<
  TItems extends Record<string, CrateItem> = Record<string, CrateItem>,
> {
  name: string;
  version?: string;
  builtin?: boolean;
  items: TItems;
}

export type MemberRef<M extends MemberDescriptor> = M extends {
  kind: "variant";
}
  ? VariantComponent
  : Refkey;

export type NamedTypeKind = "struct" | "enum" | "trait" | "type-alias";

export type SymbolRef<TSymbol extends SymbolDescriptor> = TSymbol extends {
  kind: infer K;
}
  ? K extends NamedTypeKind
    ? TSymbol extends {
        members: infer M extends Record<string, MemberDescriptor>;
      }
      ? TypeComponent & RefkeyableObject & { [N in keyof M]: MemberRef<M[N]> }
      : TypeComponent & RefkeyableObject
    : TSymbol extends {
          members: infer M extends Record<string, MemberDescriptor>;
        }
      ? RefkeyableObject & { [N in keyof M]: MemberRef<M[N]> }
      : Refkey
  : Refkey;

export type ItemRef<T extends CrateItem> = T extends SymbolDescriptor
  ? SymbolRef<T>
  : T extends Record<string, SymbolDescriptor>
    ? { [S in keyof T]: SymbolRef<T[S]> }
    : never;

export type CrateRef<TDescriptor extends CrateDescriptor = CrateDescriptor> = {
  [P in keyof TDescriptor["items"]]: ItemRef<TDescriptor["items"][P]>;
};

const crateFactoryStateSymbol: unique symbol = Symbol(
  "RustCreateCrateFactoryState",
);

interface CrateFactoryState {
  name: string;
  version?: string;
  builtin: boolean;
  scopes: WeakMap<Binder, RustCrateScope>;
}

export interface ExternalCrate {
  [crateFactoryStateSymbol]: unknown;
}

export function getCrateInfo(crate: ExternalCrate) {
  const state = getFactoryState(crate);
  return {
    name: state.name,
    version: state.version,
  };
}

export function getCrateScope(crate: ExternalCrate, binder: Binder) {
  return getFactoryState(crate).scopes.get(binder);
}

export function isBuiltinCrate(crate: ExternalCrate | RustCrateScope) {
  if (crate instanceof RustCrateScope) {
    return crate.builtin;
  }

  return getFactoryState(crate).builtin;
}

interface DescriptorEntry {
  modulePath: string;
  exportName: string;
  descriptor: SymbolDescriptor;
  symbolRefkey: Refkey;
  items: object; // reference to descriptor.items for stable refkey derivation
}

interface BinderState {
  crateScope: RustCrateScope;
  moduleScopes: Map<string, RustModuleScope>;
  createdSymbols: Map<Refkey, RustOutputSymbol>;
  /** Registering a symbol's refkeys unwraps them, re-entering materialization
   * for the entry being built. */
  materializing: Set<Refkey>;
}

/**
 * Rewire a refkey so unwrapping it first creates the symbol it names in the
 * binder currently in context.
 *
 * @remarks
 *
 * Core unwraps via `[REFKEYABLE]()` at every point that could need the symbol
 * — insertion, `<Reference>`, `getSymbolForRefkey` — so this covers every use.
 * Returning `this` keeps it a genuine `Refkey`, indistinguishable from an
 * eager one.
 */
function lazyRefkey(key: Refkey, materialize: () => void): Refkey {
  Object.defineProperty(key, REFKEYABLE, {
    value(this: Refkey) {
      materialize();
      return this;
    },
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return key;
}

function isSymbolDescriptor(value: CrateItem): value is SymbolDescriptor {
  return (
    "kind" in value && typeof (value as SymbolDescriptor).kind === "string"
  );
}

export function createCrate<const TItems extends Record<string, CrateItem>>(
  descriptor: CrateDescriptor<TItems>,
): CrateRef<CrateDescriptor<TItems>> & SymbolCreator & ExternalCrate {
  const binderStates = new WeakMap<Binder, BinderState>();
  const entries: DescriptorEntry[] = [];
  const crateFactoryState: CrateFactoryState = {
    name: descriptor.name,
    version: descriptor.version,
    builtin: descriptor.builtin ?? false,
    scopes: new WeakMap<Binder, RustCrateScope>(),
  };

  function materializeInto(binder: Binder, entry: DescriptorEntry) {
    const state = mapGet(binderStates, binder, () =>
      createBinderState(binder, descriptor, crateFactoryState),
    );

    if (
      state.createdSymbols.has(entry.symbolRefkey) ||
      state.materializing.has(entry.symbolRefkey)
    ) {
      return;
    }

    state.materializing.add(entry.symbolRefkey);
    try {
      const moduleScope = ensureModuleScope(
        state,
        entry.modulePath,
        descriptor.name,
      );
      const symbol = createSymbolFromDescriptor(binder, moduleScope, entry);
      state.createdSymbols.set(entry.symbolRefkey, symbol);
    } finally {
      state.materializing.delete(entry.symbolRefkey);
    }
  }

  /**
   * `root()` rather than `untrack()`: refkeys are unwrapped from inside
   * effects, which dispose everything created under them on re-run. Symbols
   * and scopes own effects, and are cached, so nothing would rebuild them.
   * They live as long as the binder, not as long as the first reference.
   */
  function materializeInContext(entry: DescriptorEntry) {
    const binder = useBinder();
    if (!binder) {
      return;
    }
    root(() => materializeInto(binder, entry));
  }

  const crateRef = {
    // Eager path for `<Output externals={[...]}>`, which resolves a crate
    // against a binder nothing has rendered into. Refkeys don't need it.
    [getSymbolCreatorSymbol()](binder: Binder) {
      for (const entry of entries) {
        materializeInto(binder, entry);
      }
    },
    [crateFactoryStateSymbol]: crateFactoryState,
  } as Record<string | symbol, unknown>;

  function addSymbolRef(
    target: Record<string, unknown>,
    modulePath: string,
    exportName: string,
    symbolDescriptor: SymbolDescriptor,
  ) {
    const entry: DescriptorEntry = {
      modulePath,
      exportName,
      descriptor: symbolDescriptor,
      symbolRefkey: refkey(descriptor.items, modulePath, exportName),
      items: descriptor.items,
    };
    entries.push(entry);

    const materialize = () => materializeInContext(entry);
    const symbolRefkey = lazyRefkey(entry.symbolRefkey, materialize);
    // Members exist only once their owner is built, so they share its
    // `materialize`.
    const memberRefkeyFor = (memberName: string) =>
      lazyRefkey(
        refkey(descriptor.items, modulePath, exportName, memberName),
        materialize,
      );

    const isNamedType =
      symbolDescriptor.kind === "struct" ||
      symbolDescriptor.kind === "enum" ||
      symbolDescriptor.kind === "trait" ||
      symbolDescriptor.kind === "type-alias";

    if (isNamedType) {
      // Callable component that renders Name<children> when children are
      // supplied, or just Name otherwise. The callable is wrapped in a
      // Proxy so members can be exposed under names that collide with
      // Function.prototype properties (e.g. `name`, `bind`, `caller`) —
      // those are non-writable on strict-mode function objects and would
      // throw if assigned directly.
      const base = createTypeComponent(symbolRefkey);
      const memberRefs: Record<string, unknown> = {};
      if (symbolDescriptor.members) {
        for (const [memberName, memberDesc] of Object.entries(
          symbolDescriptor.members,
        )) {
          const memberRefkey = memberRefkeyFor(memberName);
          memberRefs[memberName] =
            memberDesc.kind === "variant"
              ? createVariantComponent(
                  memberRefkey,
                  memberDesc.shape ?? "tuple",
                )
              : memberRefkey;
        }
      }
      target[exportName] = new Proxy(base, {
        get(fn, key) {
          if (key === REFKEYABLE) return () => symbolRefkey;
          if (typeof key === "string" && key in memberRefs) {
            return memberRefs[key];
          }
          return Reflect.get(fn, key);
        },
        has(fn, key) {
          if (key === REFKEYABLE) return true;
          if (typeof key === "string" && key in memberRefs) return true;
          return Reflect.has(fn, key);
        },
        ownKeys(fn) {
          return [
            ...Reflect.ownKeys(fn),
            ...Object.keys(memberRefs),
            REFKEYABLE,
          ];
        },
        getOwnPropertyDescriptor(fn, key) {
          if (key === REFKEYABLE) {
            return {
              value: () => symbolRefkey,
              writable: false,
              enumerable: false,
              configurable: true,
            };
          }
          if (typeof key === "string" && key in memberRefs) {
            return {
              value: memberRefs[key],
              writable: false,
              enumerable: true,
              configurable: true,
            };
          }
          return Reflect.getOwnPropertyDescriptor(fn, key);
        },
      });
    } else if (symbolDescriptor.members) {
      const symbolWithMembers: Record<string | symbol, unknown> = {
        [REFKEYABLE]() {
          return symbolRefkey;
        },
      };
      for (const [memberName, memberDesc] of Object.entries(
        symbolDescriptor.members,
      )) {
        const memberRefkey = memberRefkeyFor(memberName);
        if (memberDesc.kind === "variant") {
          symbolWithMembers[memberName] = createVariantComponent(
            memberRefkey,
            memberDesc.shape ?? "tuple",
          );
        } else {
          symbolWithMembers[memberName] = memberRefkey;
        }
      }
      target[exportName] = symbolWithMembers;
    } else {
      target[exportName] = symbolRefkey;
    }
  }

  for (const [key, value] of Object.entries(descriptor.items)) {
    if (isSymbolDescriptor(value)) {
      // Root symbol — spread directly onto crateRef
      addSymbolRef(crateRef, "", key, value);
    } else {
      // Submodule — create a nested object
      const moduleRefs: Record<string, unknown> = {};
      for (const [exportName, symbolDescriptor] of Object.entries(value)) {
        addSymbolRef(moduleRefs, key, exportName, symbolDescriptor);
      }
      crateRef[key] = moduleRefs;
    }
  }

  return crateRef as CrateRef<CrateDescriptor<TItems>> &
    SymbolCreator &
    ExternalCrate;
}

function getFactoryState(crate: ExternalCrate): CrateFactoryState {
  return crate[crateFactoryStateSymbol] as CrateFactoryState;
}

function createBinderState(
  binder: Binder,
  descriptor: CrateDescriptor,
  crateFactoryState: CrateFactoryState,
): BinderState {
  const crateScope = createScope(
    RustCrateScope,
    descriptor.name,
    descriptor.version,
    {
      binder,
      builtin: crateFactoryState.builtin,
      metadata: {
        external: true,
        builtin: crateFactoryState.builtin,
      },
    },
  );
  crateFactoryState.scopes.set(binder, crateScope);

  return {
    crateScope,
    moduleScopes: new Map(),
    createdSymbols: new Map(),
    materializing: new Set(),
  };
}

function ensureModuleScope(
  state: BinderState,
  modulePath: string,
  crateName: string,
) {
  const normalizedPath = normalizeModulePath(modulePath);
  return mapGet(state.moduleScopes, normalizedPath, () => {
    const segments = parseModulePath(normalizedPath);
    if (segments.length === 0) {
      return createScope(RustModuleScope, "", state.crateScope, {
        binder: state.crateScope.binder,
      });
    }

    let currentParent: RustCrateScope | RustModuleScope = state.crateScope;
    let currentPath = "";
    for (const segment of segments) {
      currentPath =
        currentPath.length === 0 ? segment : `${currentPath}::${segment}`;
      currentParent = mapGet(state.moduleScopes, currentPath, () => {
        currentParent.addChildModule({ name: segment, pub: true });
        return createScope(RustModuleScope, segment, currentParent, {
          binder: state.crateScope.binder,
          metadata: {
            crate: crateName,
          },
        });
      });
    }

    return currentParent as RustModuleScope;
  });
}

function createSymbolFromDescriptor(
  binder: Binder,
  moduleScope: RustModuleScope,
  entry: DescriptorEntry,
) {
  const { descriptor, symbolRefkey, exportName } = entry;
  const symbolName = descriptor.name ?? exportName;
  const baseMetadata = descriptor.features
    ? { ...descriptor.metadata, features: descriptor.features }
    : descriptor.metadata;
  const metadata = descriptor.canonicalCrate
    ? { ...baseMetadata, canonicalCrate: descriptor.canonicalCrate }
    : baseMetadata;
  const options = {
    binder,
    refkeys: symbolRefkey,
    symbolKind: descriptor.kind,
    metadata,
    ignoreNamePolicy: true,
    ignoreNameConflict: true,
  } as const;

  let symbol: RustOutputSymbol;

  switch (descriptor.kind) {
    case "struct":
    case "enum":
    case "trait":
    case "type-alias":
      symbol = createSymbol(
        NamedTypeSymbol,
        symbolName,
        moduleScope.types,
        descriptor.kind,
        options,
      );
      break;
    case "function":
    case "method":
      symbol = createSymbol(
        FunctionSymbol,
        symbolName,
        moduleScope.values,
        options,
      );
      break;
    default:
      symbol = createSymbol(
        RustOutputSymbol,
        symbolName,
        moduleScope.values,
        options,
      );
      break;
  }

  // Create member symbols on the type's member space
  if (descriptor.members) {
    for (const [memberName, memberDesc] of Object.entries(descriptor.members)) {
      const memberRefkey = refkey(
        entry.items,
        entry.modulePath,
        exportName,
        memberName,
      );
      const memberSymbolName = memberDesc.name ?? memberName;
      const memberMetadata = memberDesc.features
        ? { ...memberDesc.metadata, features: memberDesc.features }
        : memberDesc.metadata;
      const memberOptions = {
        binder,
        refkeys: memberRefkey,
        symbolKind: memberDesc.kind,
        metadata: memberMetadata,
        ignoreNamePolicy: true,
        ignoreNameConflict: true,
      } as const;

      switch (memberDesc.kind) {
        case "function":
        case "method": // legacy compat
          createSymbol(
            FunctionSymbol,
            memberSymbolName,
            symbol.members,
            memberDesc.associated
              ? memberOptions
              : { ...memberOptions, receiverType: "&self" },
          );
          break;
        case "field":
        case "variant":
          createSymbol(
            RustOutputSymbol,
            memberSymbolName,
            symbol.members,
            memberOptions,
          );
          break;
        default:
          createSymbol(
            RustOutputSymbol,
            memberSymbolName,
            symbol.members,
            memberOptions,
          );
          break;
      }
    }
  }

  return symbol;
}

function normalizeModulePath(path: string) {
  return path.trim();
}

function parseModulePath(path: string): string[] {
  if (path === "") {
    return [];
  }

  return path
    .split(/::|\//g)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

function mapGet<K extends WeakKey, V>(
  map: WeakMap<K, V>,
  key: K,
  init: () => V,
): V;
function mapGet<K, V>(map: Map<K, V>, key: K, init: () => V): V;
function mapGet<K extends object, V>(
  map: WeakMap<K, V> | Map<K, V>,
  key: K,
  init: () => V,
): V {
  if (map instanceof WeakMap) {
    let value = map.get(key);
    if (value === undefined) {
      value = init();
      map.set(key, value);
    }
    return value;
  }

  let value = map.get(key);
  if (value === undefined) {
    value = init();
    map.set(key, value);
  }
  return value;
}
