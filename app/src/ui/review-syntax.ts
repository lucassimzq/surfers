/* Syntax colours for the file viewer. Runs in a worker (review-syntax.worker.ts), so big files never block scrolling. */

export { languageFor, highlightFile, highlightDiff } from '../shared/syntax';
