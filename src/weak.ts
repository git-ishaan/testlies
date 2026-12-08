import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Node } from "@babel/types";
import type { WeakTest } from "./model.js";
import { parseSource } from "./mutate.js";

/** Matchers that only pin down a snapshot or that a value exists, never what it is. */
const SNAPSHOT = /^to(?:Match(?:Inline|File)?Snapshot|ThrowErrorMatching(?:Inline)?Snapshot)$/;
const EXISTENCE = new Set(["toBeDefined", "toBeTruthy"]);
/** Negated matchers that also only say "it exists": `.not.toBeUndefined()`, `.not.toBeNull()`, `.not.toBeFalsy()`. */
const NOT_EXISTENCE = new Set(["toBeUndefined", "toBeNull", "toBeFalsy"]);
const DESCRIBE = new Set(["describe", "context", "suite"]);
const TEST = new Set(["it", "test", "specify"]);
/** Calls that probably assert inside: node:assert, chai's assert, and helpers named like checks. */
const ASSERTING_HELPER = /^(?:assert|expect|verify|check|should|ensure)/i;

type Kind = "snapshot" | "existence" | "constant" | "strong";

/**
 * Tests whose assertions can't catch a wrong value: none at all, only snapshots, only "it exists"
 * (toBeDefined, toBeTruthy), or only assertions about constants (`expect(true).toBe(true)`). Read from the test
 * files' source; names match the runner's ("file › describe … title"). Tests with computed names are skipped.
 */
export function weakTests(root: string, testFiles: string[]): WeakTest[] {
  const out: WeakTest[] = [];
  for (const file of testFiles) {
    let code: string;
    try {
      code = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }
    const ast = parseSource(file, code);
    if (!ast) continue;
    walkSuite(ast.program as unknown as Node, [], (title, body) => {
      const kinds = assertionsIn(body);
      const reason = reasonFor(kinds);
      if (reason) out.push({ test: `${file} › ${title}`, reason });
    });
  }
  return out;
}

function reasonFor(kinds: Kind[]): string | null {
  if (kinds.length === 0) return "no assertions";
  if (kinds.includes("strong")) return null;
  const only = (k: Kind) => kinds.every((x) => x === k);
  if (only("snapshot")) return "only snapshot matches";
  if (only("existence")) return "only checks that a value exists (toBeDefined, toBeTruthy)";
  if (only("constant")) return "only asserts on constants (like expect(true).toBe(true))";
  return "only weak assertions (snapshots, existence checks or constants)";
}

/** Visits describe blocks and test cases, calling `onTest` with the full name and the test function's body. */
function walkSuite(node: Node, titles: string[], onTest: (title: string, body: Node) => void): void {
  visit(node, (n) => {
    if (n.type !== "CallExpression") return true;
    const name = baseName(n.callee);
    const title = literalString(n.arguments[0] as Node | undefined);
    const fn = n.arguments.find((a) => a.type === "ArrowFunctionExpression" || a.type === "FunctionExpression") as Node | undefined;
    if (!name || title === undefined || !fn) return true;
    if (DESCRIBE.has(name)) {
      walkSuite((fn as { body: Node }).body, [...titles, title], onTest);
      return false;
    }
    if (TEST.has(name) && !isSkipped(n.callee)) {
      onTest([...titles, title].join(" "), (fn as { body: Node }).body);
      return false;
    }
    return true;
  });
}

/** The kind of every assertion in a test body. */
function assertionsIn(body: Node): Kind[] {
  const kinds: Kind[] = [];
  visit(body, (n) => {
    if (n.type !== "CallExpression") return true;
    const expectation = expectChain(n);
    if (expectation) {
      kinds.push(classify(expectation));
      return false;
    }
    const callee = n.callee;
    if (callee.type === "MemberExpression" && callee.object.type === "Identifier" && callee.object.name === "expect") return true; // expect.assertions(n), expect.hasAssertions()
    const name = callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" && callee.property.type === "Identifier" ? callee.property.name : callee.type === "MemberExpression" && callee.object.type === "Identifier" ? callee.object.name : "";
    const owner = callee.type === "MemberExpression" && callee.object.type === "Identifier" ? callee.object.name : "";
    if (ASSERTING_HELPER.test(name) || owner === "assert") kinds.push("strong");
    return true;
  });
  return kinds;
}

interface Expectation {
  matcher: string;
  negated: boolean;
  subject: Node | undefined;
}

/** `expect(x)[.not|.resolves|.rejects]*.matcher(...)`: the matcher, whether it's negated, and x. */
function expectChain(call: Node & { type: "CallExpression" }): Expectation | undefined {
  if (call.callee.type !== "MemberExpression" || call.callee.property.type !== "Identifier") return undefined;
  const matcher = call.callee.property.name;
  let negated = false;
  let obj: Node = call.callee.object;
  while (obj.type === "MemberExpression" && obj.property.type === "Identifier" && ["not", "resolves", "rejects"].includes(obj.property.name)) {
    if (obj.property.name === "not") negated = !negated;
    obj = obj.object;
  }
  if (obj.type !== "CallExpression") return undefined;
  const root = obj.callee;
  const isExpect = (root.type === "Identifier" && root.name === "expect") || (root.type === "MemberExpression" && root.object.type === "Identifier" && root.object.name === "expect" && root.property.type === "Identifier" && root.property.name === "soft");
  return isExpect ? { matcher, negated, subject: obj.arguments[0] as Node | undefined } : undefined;
}

function classify(e: Expectation): Kind {
  if (SNAPSHOT.test(e.matcher)) return "snapshot";
  if ((!e.negated && EXISTENCE.has(e.matcher)) || (e.negated && NOT_EXISTENCE.has(e.matcher))) return "existence";
  if (e.subject && isConstant(e.subject)) return "constant";
  return "strong";
}

const isConstant = (n: Node) => n.type === "BooleanLiteral" || n.type === "NumericLiteral" || n.type === "StringLiteral" || n.type === "NullLiteral" || (n.type === "Identifier" && n.name === "undefined");

/** `it`, `test.only`, `describe.concurrent` … → it, test, describe. */
function baseName(callee: Node): string | undefined {
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression" && callee.object.type === "Identifier") return callee.object.name;
  return undefined;
}

/** Skipped and todo tests never run, so they aren't reported. */
const isSkipped = (callee: Node) => callee.type === "MemberExpression" && callee.property.type === "Identifier" && ["skip", "todo"].includes(callee.property.name);

function literalString(n: Node | undefined): string | undefined {
  if (!n) return undefined;
  if (n.type === "StringLiteral") return n.value;
  if (n.type === "TemplateLiteral" && n.expressions.length === 0) return n.quasis.map((q) => q.value.cooked ?? q.value.raw).join("");
  return undefined;
}

/** Depth-first walk; `enter` returns false to skip a node's children. */
function visit(node: Node, enter: (n: Node) => boolean): void {
  if (!enter(node)) return;
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "start" || key === "end" || key === "leadingComments" || key === "trailingComments" || key === "innerComments") continue;
    const value = (node as unknown as Record<string, unknown>)[key];
    if (Array.isArray(value)) {
      for (const v of value) if (v && typeof v === "object" && typeof (v as Node).type === "string") visit(v as Node, enter);
    } else if (value && typeof value === "object" && typeof (value as Node).type === "string") visit(value as Node, enter);
  }
}
