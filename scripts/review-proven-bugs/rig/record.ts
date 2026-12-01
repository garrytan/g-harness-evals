// The session record every review-proven-bugs host driver writes as <session dir>/session.json, the same shape for
// Claude Code, Codex and QM, so one collector and one scorer read every cell.
import type { Anchor } from './findings.ts';
import type { Arm, Harness, Route } from './prompt.ts';
import type { TerminalState } from './gaps.ts';

export const SESSION_SCHEMA = 'review-proven-bugs-session/1';

export interface RouteMeter { requests: number; refused: number; unknown: number; usd: number | null; input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; models: string[] }

export interface SessionRecord {
  schema: typeof SESSION_SCHEMA;
  arm_id: string; cell: string; harness: Harness; arm: Arm; model: string; route: Route;
  unit: string; pass: number; trial_id: string;
  /** what ran: image ids and tags (Claude Code, Codex), QM's commit and images, the harness version */
  host: Record<string, unknown>;
  /** gstack in this session: null on a plain arm; commit, version and the install route otherwise */
  gstack: { commit: string; version: string; install: string } | null;
  prompt: { sha256: string; prefix: string; prefix_sha256: string | null; told_file_sha256: string | null; body_template_sha256: string; suffix_sha256: string; pr_sha256: string; base: string };
  terminal: { state: TerminalState; detail: string; exit_code: number };
  wall_ms: number;
  /** the proxy's meter for this session's slot, per provider route; usd null when any line is unpriced */
  cost: { usd: number | null; by_route: Partial<Record<Route, RouteMeter>> };
  parse: { outcome: 'findings' | 'empty' | 'missing' | 'malformed' | 'none'; reason: string | null; findings: number };
  findings: Array<{ id: string; file: string; path: string | null; lines: [number, number] | null; head_lines: [number, number] | null; anchor: Anchor; quote: string | null; blocking: boolean; claim: string; note: string | null }>;
  /** exposure signals read from the session's own logs (exposure.ts); null fields mean the host cannot show that signal */
  exposure: {
    skill_opened: boolean | null; skill_open_how: string | null;
    /** the session's first step matched the first-step marker (first-step.ts; after the open on gstack arms, from start on plain arms).
     *  first_step_matched follows the widened marker (internal-task E1); both strict and widened booleans are recorded. */
    first_step_matched: boolean | null;
    first_step_matched_strict?: boolean | null;
    first_step_matched_widened?: boolean | null;
    first_step: string | null;
    readers_started: string[] | null; readers_returned: string[] | null; readers_refused: number | null;
    second_model: { route: Route | null; requests: number; outside_status: string | null } | null;
    note: string | null;
  };
  /** the clean-arm audit: reads of any gstack file in this session, and on a plain arm the preflight's absence record.
   *  repo_skill_reads lists reads of the unit repo's own SKILL.md files (skill-files.ts), which never contaminate. */
  audit: { gstack_reads: number; examples: string[]; verdict: 'clean' | 'contaminated' | 'unobservable' | 'not-applicable'; preflight: Record<string, unknown>; repo_skill_reads?: string[] };
}
