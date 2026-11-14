export { runEngine, sample, BaselineError, DEFAULT_MAX_MUTANTS, type EngineOptions, type EngineResult } from "./engine.js";
export { buildReport, decorative, isAgentWritten, DECORATIVE_MIN } from "./score.js";
export { mutantsFor, apply, parses } from "./mutate.js";
export { detect, isSource, isTestFile, type Project } from "./detect.js";
export { renderText, renderMarkdown, badge, card, html, fixPrompt, envValues, redact, type TextOptions } from "./report.js";
export * from "./model.js";
