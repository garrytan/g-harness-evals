// Whether a session followed the review skill's first step after opening it (the told-arm exposure gate, method correction
// 2026-11-30, widened under internal-task E1 on 2026-12-01): the session's first non-preamble command matches the marker. QM's
// strict marker is gstack-review's first_step_marker in qm/edition.json at 72eb8c3b; Claude Code and Codex use the same
// regex. Under E1, the widened marker also counts base-branch detection (git remote, branch, fetch, rev-parse or
// merge-base) as well as git diff or diff-base.sh, applied identically across every harness and arm (including plain arms,
// read from the start of the session so treatment-minus-plain specificity can be reported). Both first_step_matched_strict
// and first_step_matched_widened are kept in every output; first_step_matched reflects the widened marker.

/** gstack-review's first_step_marker in qm/edition.json at 72eb8c3b (strict). */
export const REVIEW_FIRST_STEP_MARKER = String.raw`diff-base\.sh|\bgit\s+(diff|merge-base)\b`;
export const REVIEW_FIRST_STEP_MARKER_STRICT = REVIEW_FIRST_STEP_MARKER;

/** Base-branch detection commands added under internal-task E1 (2026-12-01). */
export const REVIEW_FIRST_STEP_BASE_DETECTION = String.raw`\bgit\s+(remote|branch|fetch|rev-parse|merge-base)\b`;

/** Widened first-step marker (internal-task E1): strict plus base-branch detection. */
export const REVIEW_FIRST_STEP_MARKER_WIDENED = String.raw`diff-base\.sh|\bgit\s+(diff|merge-base|remote|branch|fetch|rev-parse)\b`;

/** Widen any strict edition marker with the base-branch detection clause. */
export function widenedMarker(strict = REVIEW_FIRST_STEP_MARKER_STRICT): string {
  return strict === REVIEW_FIRST_STEP_MARKER_STRICT ? REVIEW_FIRST_STEP_MARKER_WIDENED : strict + '|' + REVIEW_FIRST_STEP_BASE_DETECTION;
}

/** The first step among the shell commands a session ran after the open, in order. skip names commands that are the
 *  skill's own machinery (gstack's preamble and helpers on Claude Code and Codex); a skipped command still counts when it
 *  matches the marker. */
export function firstStep(commands: readonly string[], marker: string, skip: RegExp | null = null): { first_step: string | null; first_step_matched: boolean } {
  const re = new RegExp(marker);
  for (const c of commands) {
    if (re.test(c)) return { first_step: c.slice(0, 300), first_step_matched: true };
    if (skip && skip.test(c)) continue;
    return { first_step: c.slice(0, 300), first_step_matched: false };
  }
  return { first_step: null, first_step_matched: false };
}

export interface FirstStepBoth {
  first_step: string | null;
  first_step_matched: boolean;
  first_step_matched_strict: boolean;
  first_step_matched_widened: boolean;
}

/** Evaluate both strict and widened markers over the same command sequence; first_step_matched follows the widened rule. */
export function firstStepBoth(
  commands: readonly string[],
  strictMarker = REVIEW_FIRST_STEP_MARKER_STRICT,
  skip: RegExp | null = null,
  widened = widenedMarker(strictMarker),
): FirstStepBoth {
  const strict = firstStep(commands, strictMarker, skip);
  const wide = firstStep(commands, widened, skip);
  return {
    first_step: wide.first_step,
    first_step_matched: wide.first_step_matched,
    first_step_matched_strict: strict.first_step_matched,
    first_step_matched_widened: wide.first_step_matched,
  };
}
