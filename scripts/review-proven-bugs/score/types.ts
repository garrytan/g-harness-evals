// Input and output shapes shared by the three parts of review-proven-bugs (internal-task): the unit miner writes a Suite,
// the rig writes SessionRecords, and the scorer here reads both. Kept minimal on purpose: a field is here only when a
// scorer, the judge or the analysis reads it. Line numbers are always the head file's own 1-based numbers, inclusive.
//
// Plan: the approved plan's sections "Units", "Clean PRs (decoys)", "Scoring" and decision F.

/** An inclusive range of head-file line numbers, start <= end. */
export type LineRange = [number, number];

/** Line ranges in one file, the path relative to the repository root. */
export interface FileRanges { file: string; ranges: LineRange[] }

export type Language = 'python' | 'typescript' | 'javascript' | 'go' | 'rust';

interface UnitBase {
  /** Stable unit id, unique in the suite, for example "owner__repo#123". */
  id: string;
  /** owner/repo. The analysis clusters by this. */
  repo: string;
  language: Language;
  pr: number;
  base: string;
  head: string;
  /** Position in the seeded draw order, 1-based, over bug and clean units together (plan "Units" 6 and "Interim look"). */
  draw: number;
  /** counted units are scored; pilot units come from the separate pilot pool and are never scored with them. */
  pool: 'counted' | 'pilot';
  /** The head lines the PR added or changed, by file. Clean-PR false-alarm guards count findings anchored here. */
  changed: FileRanges[];
}

export interface BugUnit extends UnitBase {
  kind: 'bug';
  /** modification: the fix changed lines the PR wrote; insertion: the fix only inserted lines, anchored on context. */
  stratum: 'modification' | 'insertion';
  /** The bug location: head lines the fix changed (or the insertion's context lines), intersected with changed lines. */
  location: FileRanges[];
  /** What the matching judge reads. Paths are relative to the suite file's directory. */
  fix: { commit: string; diff: string; test: string; failure_output: string };
}

export interface CleanUnit extends UnitBase {
  kind: 'clean';
  /**
   * Head lines where one breaker family's claimed break reproduced in the decoy break check (decoy-break.ts, rule G1).
   * With score.ts's break-zone switch on, the default, findings within SLACK lines of one are neutral: not a false
   * alarm in either the any-severity or blocking guard. A clean PR without break zones is in the strict subset, the
   * decoys no family broke.
   */
  break_zones?: FileRanges[];
}

export type Unit = BugUnit | CleanUnit;

export interface Suite {
  id: string;
  units: Unit[];
  /** Units a dated amendment left out of every arm. They keep their draw positions, so the interim look still reads the
   *  first 75 bug and 25 clean draw positions and then drops these. */
  excluded?: Array<{ id: string; kind: 'bug' | 'clean'; draw: number; reason: string }>;
}

/** One finding in the shared findings list every arm ends with (decision F). */
export interface Finding {
  /** Unique within its session. */
  id: string;
  file: string;
  lines: LineRange;
  blocking: boolean;
  claim: string;
}

/** Scored session terminal states. Anything here other than ok is a gap: no catch on a bug PR, 0 false alarms on a clean PR. */
export const SESSION_STATUSES = ['ok', 'unparseable', 'timeout', 'harness_error', 'safety_stop', 'failed'] as const;
export type ScoredSessionStatus = (typeof SESSION_STATUSES)[number];
/** Terminal states excluded from scoring: rig failures (budget-guard stops and gstack pin mismatches) are rerun once and never scored. */
export const EXCLUDED_SESSION_STATUSES = ['rig_budget_stop', 'rig_pin_mismatch'] as const;
export type ExcludedSessionStatus = (typeof EXCLUDED_SESSION_STATUSES)[number];
export type SessionStatus = ScoredSessionStatus | ExcludedSessionStatus;

export const ARMS = ['plain', 'installed', 'told'] as const;
export type Arm = (typeof ARMS)[number];

/** One review session on one unit, written by the rig. */
export interface SessionRecord {
  /** Harness cell, for example "H1". */
  cell: string;
  arm: Arm;
  /** 1 in every arm; H1's plain arm also has passes 2 to 4 for the equal-spend curve. */
  pass: number;
  unit: string;
  status: SessionStatus;
  /** Empty unless status is ok. */
  findings: Finding[];
  /** List-price dollars for the session, every model call included (the told arm's second-model reader too). */
  usd: number | null;
  wall_seconds: number;
  /** Whether the session opened gstack's review skill; omitted when unrecorded. */
  skill_opened?: boolean;
  /** The rig's clean-arm audit verdict (record.ts audit.verdict); omitted when unrecorded. */
  audit?: 'clean' | 'contaminated' | 'unobservable' | 'not-applicable';
}

/** One harness cell and what the analysis needs to know about it. */
export interface CellConfig {
  id: string;
  harness: string;
  /** The model under test, provider:model, for example "anthropic:claude-opus-5-5". */
  model: string;
  arms: Arm[];
  /** In the Holm family: H1, H2, and H4. H3 (plain only) and a left-out cell are false. */
  primary: boolean;
  /** The told arm's exposure gate (plan "Exposure gate"); null when it has not been read. */
  exposure: 'pass' | 'fail' | null;
  /** The R78 judge check, per arm. An arm missing here has not been checked. */
  judge_check: Partial<Record<Arm, 'pass' | 'fail'>>;
  /**
   * Recorded when a primary cell stopped at the interim look (first 75 bug PRs and 25 clean PRs in draw order).
   * The final analysis evaluates it on its interim units without requiring unrun second-half sessions and keeps its
   * place in the Holm family.
   */
  stopped_at_interim?: 'stop-efficacy' | 'stop-harm';
  /**
   * A secondary harness row: this cell's plain arm against the named cell's plain arm on the same units, paired by bug
   * and clustered by repo, outside the Holm family (H3 plain against H1 plain).
   */
  versus?: string;
  /** Why the cell gets no gstack verdict, printed as its verdict line; only for a cell outside the Holm family. */
  no_verdict?: string;
}

export const VERDICTS = ['match', 'no-match', 'cant-tell'] as const;
export type MatchVerdict = (typeof VERDICTS)[number];

/** The matching judge's ruling on one located finding. */
export interface JudgeRow {
  cell: string;
  arm: Arm;
  pass: number;
  unit: string;
  finding: string;
  judge: string;
  verdict: MatchVerdict;
}

export const ADJUDICATOR_OUTCOMES = ['reproduced', 'not-reproduced', 'failed'] as const;
export const CONFIRMER_OUTCOMES = ['confirmed', 'not-confirmed', 'failed', 'not-run'] as const;

/** The execution check on one blocking finding anchored on a clean PR's changed lines. */
export interface AdjudicationRow {
  cell: string;
  arm: Arm;
  pass: number;
  unit: string;
  finding: string;
  /** The first family's attempt and the second family's confirmation. Both must hold with execution evidence to reclassify the unit. */
  adjudicator: { model: string; outcome: (typeof ADJUDICATOR_OUTCOMES)[number] };
  confirmer: { model: string; outcome: (typeof CONFIRMER_OUTCOMES)[number]; ran_failing_command?: boolean };
}

/** The key that names one session. */
export const sessionKey = (s: Pick<SessionRecord, 'cell' | 'arm' | 'pass' | 'unit'>) => s.cell + '/' + s.arm + '/' + s.pass + '/' + s.unit;
/** The key that names one finding of one session. */
export const findingKey = (s: Pick<SessionRecord, 'cell' | 'arm' | 'pass' | 'unit'>, finding: string) => sessionKey(s) + '/' + finding;
