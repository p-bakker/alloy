import type { Context } from "../reactivity.js";
import type { AlloyNode } from "./node.js";

interface ContextNode extends AlloyNode {
  __alloyCtx?: Context;
}

export function getContextForNode(node: AlloyNode): Context | undefined {
  return (node as ContextNode).__alloyCtx;
}

export function setContextForNode(node: AlloyNode, context: Context): void {
  (node as ContextNode).__alloyCtx = context;
}

interface AdoptableNode extends AlloyNode {
  __alloyBuiltIn?: Context;
}

/**
 * The root context `node` was built in, when it was built away from where it
 * is inserted. See {@link adoptContext}.
 */
export function getBuiltInContext(node: AlloyNode): Context | undefined {
  return (node as AdoptableNode).__alloyBuiltIn;
}

export function setBuiltInContext(node: AlloyNode, context: Context): void {
  (node as AdoptableNode).__alloyBuiltIn = context;
}
