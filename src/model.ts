/** The 8 mutation operators. */
export const OPERATORS = ["boundary", "equality", "logical", "arithmetic", "boolean", "return", "conditional", "call-removal"] as const;
export type Operator = (typeof OPERATORS)[number];

/** One small deliberate break in the code. */
export interface Mutant {
  /** Stable id: file, offset and operator. Same code → same ids. */
  id: string;
  file: string;
  line: number;
  operator: Operator;
  /** Character range in the original file that gets replaced. */
  start: number;
  end: number;
  replacement: string;
  /** The original and mutated source line, for the report. */
  before: string;
  after: string;
  /**
   * The mutant may behave exactly like the original, so no test could catch it: a boundary flip whose branch
   * returns one of the compared values (`if (n < lo) return lo`, `a < b ? a : b`). Still scored, but marked.
   */
  possiblyEquivalent?: true;
}

/**
 * caught: at least one test failed (or the run timed out). survived: every related test passed.
 * invalid: the mutant didn't load (syntax or module error), excluded from the score.
 * no-tests: no test is related to the file, excluded from the score and reported separately.
 */
export type MutantStatus = "caught" | "survived" | "timeout" | "invalid" | "no-tests";

export interface MutantResult extends Mutant {
  status: MutantStatus;
  /** Tests that ran against this mutant ("file › name"). */
  ran: string[];
  /** Tests that failed: the ones that caught it. */
  caughtBy: string[];
  durationMs: number;
  /** Reused from an earlier run: neither the mutated file nor the tests that ran changed since. */
  cached?: true;
}

/** A test whose assertions can't catch a wrong value, found by reading its source. */
export interface WeakTest {
  test: string;
  /** "no assertions", "only snapshot matches", "only checks that a value exists …", "only asserts on constants …". */
  reason: string;
}

export interface DecorativeTest {
  test: string;
  /** Mutants it ran against. */
  related: number;
  caught: 0;
}

export interface AuthorshipSplit {
  /** Test files whose creating commit carries an agent trailer (likely, never certain). */
  agentFiles: string[];
  humanFiles: string[];
  agent: { caught: number; total: number; honesty: number | null };
  human: { caught: number; total: number; honesty: number | null };
}

export interface Report {
  version: string;
  runner: "vitest" | "jest";
  scope: { mode: "diff" | "all"; base?: string; files: string[] };
  /** caught / (caught + survived), timeouts count as caught; null when nothing could be scored. */
  honesty: number | null;
  counts: { total: number; caught: number; survived: number; timeout: number; invalid: number; noTests: number; generated: number; sampled: boolean; cached: number };
  decorative: DecorativeTest[];
  /** Tests that passed in one baseline run and failed in the other: left out of the score. */
  flaky: string[];
  /** Related tests with weak assertions: likely reasons mutants survive. */
  weak: WeakTest[];
  survivors: MutantResult[];
  mutants: MutantResult[];
  authorship?: AuthorshipSplit;
  durationMs: number;
}

export class UserError extends Error {
  override name = "UserError";
}
