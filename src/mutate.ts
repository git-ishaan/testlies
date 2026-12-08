import { parse, type ParserPlugin } from "@babel/parser";
import type { Node } from "@babel/types";
import type { Mutant, Operator } from "./model.js";

const BOUNDARY: Record<string, string> = { ">": ">=", ">=": ">", "<": "<=", "<=": "<" };
const EQUALITY: Record<string, string> = { "===": "!==", "!==": "===", "==": "!=", "!=": "==" };
const LOGICAL: Record<string, string> = { "&&": "||", "||": "&&" };
const ARITHMETIC: Record<string, string> = { "+": "-", "-": "+", "*": "/", "/": "*", "%": "*" };
/** Calls whose removal only changes output, not behavior a test should pin down. */
const LOGGING = /^(?:console|logger|log|debug)$/;
/** TypeScript nodes that wrap a runtime expression; every other TS* node is type-level and never mutated. */
const TS_EXPRESSION = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "TSInstantiationExpression", "TSEnumDeclaration", "TSEnumBody", "TSEnumMember", "TSParameterProperty", "TSExportAssignment"]);

export function parseSource(path: string, code: string) {
  const plugins: ParserPlugin[] = /\.[cm]?tsx?$/.test(path) ? (path.endsWith("x") ? ["typescript", "jsx"] : ["typescript"]) : ["jsx"];
  try {
    return parse(code, { sourceType: "unambiguous", plugins, allowReturnOutsideFunction: true, errorRecovery: false });
  } catch {
    return undefined;
  }
}

/** True when the code still parses: mutants that don't are invalid before anything runs. */
export const parses = (path: string, code: string) => parseSource(path, code) !== undefined;

/**
 * Every mutant for a file, in a fixed order. `lines` limits them to changed lines (diff scope);
 * "all" mutates the whole file. Returns undefined when the file doesn't parse.
 */
export function mutantsFor(file: string, code: string, lines: Set<number> | "all"): Mutant[] | undefined {
  const ast = parseSource(file, code);
  if (!ast) return undefined;
  const lineStarts = [0];
  for (let i = 0; i < code.length; i++) if (code.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const ignored = new Set<number>();
  for (const c of ast.comments ?? []) if (/testlies-ignore-next-line/.test(c.value) && c.loc) ignored.add(c.loc.end.line + 1);

  const out: Mutant[] = [];
  const add = (node: Node, operator: Operator, start: number, end: number, replacement: string, equivalent = false) => {
    const line = node.loc?.start.line ?? 1;
    if (ignored.has(line) || (lines !== "all" && !lines.has(line))) return;
    const m = describe(file, code, lineStarts, operator, start, end, replacement, line, out.length);
    if (equivalent) m.possiblyEquivalent = true;
    out.push(m);
  };

  // Iterative walk with a "type-level" flag, so `type A = true` and `x: 1 | 2` are never touched.
  const stack: { node: Node; inType: boolean; parent?: Node }[] = [{ node: ast.program, inType: false }];
  while (stack.length > 0) {
    const { node, inType: parentInType, parent } = stack.pop() as { node: Node; inType: boolean; parent?: Node };
    const inType = parentInType || (node.type.startsWith("TS") && !TS_EXPRESSION.has(node.type)) || node.type === "ImportDeclaration";
    if (!inType) visit(node, code, add, parent);
    const children: Node[] = [];
    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "extra" || key.endsWith("Comments")) continue;
      const value = (node as unknown as Record<string, unknown>)[key];
      for (const c of Array.isArray(value) ? value : [value]) if (c && typeof c === "object" && typeof (c as { type?: unknown }).type === "string") children.push(c as Node);
    }
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i] as Node, inType, parent: node });
  }
  return out.sort((a, b) => a.start - b.start || a.operator.localeCompare(b.operator) || a.replacement.localeCompare(b.replacement));
}

type Add = (node: Node, operator: Operator, start: number, end: number, replacement: string, equivalent?: boolean) => void;

function visit(node: Node, code: string, add: Add, parent?: Node): void {
  const s = node.start ?? 0;
  const e = node.end ?? 0;
  switch (node.type) {
    case "BinaryExpression": {
      const op = node.operator;
      const at = operatorAt(code, node.left.end ?? s, node.right.start ?? e, op);
      if (at === undefined) return;
      if (BOUNDARY[op]) add(node, "boundary", at, at + op.length, BOUNDARY[op], boundaryMayBeEquivalent(node, parent, code));
      else if (EQUALITY[op]) add(node, "equality", at, at + op.length, EQUALITY[op]);
      else if (ARITHMETIC[op] && !isConcatenation(node) && !isEquivalentArithmetic(node)) add(node, "arithmetic", at, at + op.length, ARITHMETIC[op]);
      return;
    }
    case "LogicalExpression": {
      const at = operatorAt(code, node.left.end ?? s, node.right.start ?? e, node.operator);
      if (at !== undefined && LOGICAL[node.operator]) add(node, "logical", at, at + node.operator.length, LOGICAL[node.operator] as string);
      return;
    }
    case "BooleanLiteral":
      add(node, "boolean", s, e, node.value ? "false" : "true");
      return;
    case "ReturnStatement": {
      const arg = node.argument;
      if (!arg || (arg.type === "Identifier" && arg.name === "undefined") || (arg.type === "UnaryExpression" && arg.operator === "void") || arg.type === "BooleanLiteral") return;
      add(node, "return", arg.start ?? s, arg.end ?? e, "undefined");
      return;
    }
    case "IfStatement": {
      const t = node.test;
      if (t.type === "BooleanLiteral") return;
      add(node, "conditional", t.start ?? s, t.end ?? e, "true");
      add(node, "conditional", t.start ?? s, t.end ?? e, "false");
      return;
    }
    case "ExpressionStatement": {
      const expr = node.expression.type === "AwaitExpression" ? node.expression.argument : node.expression;
      if ((expr.type === "CallExpression" || expr.type === "OptionalCallExpression") && !isLogging(expr.callee) && expr.callee.type !== "Super") {
        // A lone ";" keeps `if (x) doThing();` valid.
        add(node, "call-removal", s, e, ";");
      }
      return;
    }
    default:
      return;
  }
}

/** The operator's offset between its operands, skipping comments and parentheses. */
function operatorAt(code: string, from: number, to: number, op: string): number | undefined {
  const between = code.slice(from, to);
  const cleaned = between.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => " ".repeat(m.length));
  const escaped = op.replace(/[|*+?^$]/g, "\\$&");
  const m = new RegExp(`(?<![=!<>&|*/%+-])${escaped}(?![=&|>])`).exec(cleaned);
  return m ? from + m.index : undefined;
}

/**
 * At the boundary (a === b) both operands are equal, so a branch that returns one of them gives the same result
 * whichever way the comparison goes: `if (n < lo) return lo` and `a < b ? a : b`.
 */
function boundaryMayBeEquivalent(node: Node & { type: "BinaryExpression" }, parent: Node | undefined, code: string): boolean {
  const text = (n: Node | null | undefined) => (n ? code.slice(n.start ?? 0, n.end ?? 0).replace(/\s+/g, "") : "");
  const operands = new Set([text(node.left), text(node.right)]);
  if (parent?.type === "ConditionalExpression" && parent.test === node) return operands.has(text(parent.consequent)) && operands.has(text(parent.alternate));
  if (parent?.type !== "IfStatement" || parent.test !== node) return false;
  let branch: Node = parent.consequent;
  if (branch.type === "BlockStatement" && branch.body.length === 1) branch = branch.body[0] as Node;
  return branch.type === "ReturnStatement" && operands.has(text(branch.argument));
}

const isString = (n: Node) => n.type === "StringLiteral" || n.type === "TemplateLiteral";
const isConcatenation = (n: Node & { type: "BinaryExpression" }) => n.operator === "+" && (isString(n.left) || isString(n.right));
/** x * 1 vs x / 1 and x + 0 vs x - 0 behave the same: never generated. */
function isEquivalentArithmetic(n: Node & { type: "BinaryExpression" }): boolean {
  const right = n.right;
  if (right.type !== "NumericLiteral") return false;
  return ((n.operator === "*" || n.operator === "/") && right.value === 1) || ((n.operator === "+" || n.operator === "-") && right.value === 0);
}

function isLogging(callee: Node): boolean {
  let root: Node = callee;
  while (root.type === "MemberExpression" || root.type === "OptionalMemberExpression") root = root.object;
  return root.type === "Identifier" && LOGGING.test(root.name);
}

function describe(file: string, code: string, lineStarts: number[], operator: Operator, start: number, end: number, replacement: string, line: number, n: number): Mutant {
  const lineStart = lineStarts[line - 1] ?? 0;
  const nextBreak = code.indexOf("\n", lineStart);
  const lineEnd = nextBreak === -1 ? code.length : nextBreak;
  const before = code.slice(lineStart, lineEnd);
  const mutatedLine = start <= lineEnd ? `${code.slice(lineStart, start)}${replacement}${end <= lineEnd ? code.slice(end, lineEnd) : "…"}` : before;
  const col = start - lineStart + 1;
  return { id: `${file}:${line}:${col}:${operator}:${replacement}#${n}`.replace(/#\d+$/, ""), file, line, operator, start, end, replacement, before: before.trim(), after: mutatedLine.trim() };
}

/** The file's code with one mutant applied. */
export const apply = (code: string, m: Mutant) => `${code.slice(0, m.start)}${m.replacement}${code.slice(m.end)}`;
