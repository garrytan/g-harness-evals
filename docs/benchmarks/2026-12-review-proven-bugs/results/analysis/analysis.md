Suite review-proven-bugs-2026-12: 141 bug PRs, 23 clean PRs (25 reclassified as buggy and left out), 5 of them with no break zone (strict subset); break zones on. Measure judged, guard final, bootstrap seed 20261201 with 10000 draws, sign-flip seed 20261201 with 10000 draws.

H1 (claude-code, anthropic:claude-opus-5-5, primary):
  exposure gate (told opened the skill in at least 90% of sessions): pass
  plain: 164 sessions, gaps 0.0%, blocking rate (model trait) 10.1%, 3 any-severity findings (12.0% of them) and 0 blocking findings on clean PRs neutral in break zones (0.0% of them), $0.32 per session, $1.55 per caught bug.
  installed: 164 sessions, gaps 1.8%, activation 33.5% (55/164), blocking rate (model trait) 10.1%, 3 any-severity findings (8.1% of them) and 0 blocking findings on clean PRs neutral in break zones (0.0% of them), $0.86 per session, $3.45 per caught bug.
  told: 164 sessions, gaps 0.0%, activation 100.0% (164/164), blocking rate (model trait) 10.1%, 13 any-severity findings (14.4% of them) and 0 blocking findings on clean PRs neutral in break zones (0.0% of them), $5.65 per session, $16.98 per caught bug.
  told minus plain:
    any-severity catch (primary) 35.5% vs 22.0% on 141 bugs in 83 repos: +13.5 points [+8.6, +18.5], p 0.00010, Holm 0.00030.
    blocking-only catch (secondary) 10.6% vs 7.1% on 141 bugs in 83 repos: +3.5 points [0.0, +7.3], p 0.121.
    location-only catch (secondary): any-severity +25.5 [+19.0, +32.6], blocking +7.8 [+3.6, +12.7].
    any-severity false alarms per clean PR (distinct places outside break zones) 2.35 vs 0.65 on 23 clean PRs: +1.70 [1.22, 2.22], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    mean findings per clean PR 3.91 vs 1.09 on 23 clean PRs: +2.83 [2.22, 3.48].
    clean-PR any-finding rate (outside break zones) 87.0% vs 39.1% on 23 clean PRs: +47.8 points [+26.1, +69.6].
    mean findings per bug PR 7.81 vs 2.43 on 141 bug PRs: +5.38 [4.86, 5.92].
    blocking false alarms per clean PR 0.04 vs 0.04 on 23 clean PRs: 0.00 [-0.13, 0.13], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    sensitivity, strict subset (clean PRs no breaker broke): any-severity false alarms per clean PR 1.60 vs 0.60 on 5 clean PRs: +1.00 [0.40, 1.60] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.00 vs 0.00 on 5 clean PRs: 0.00 [0.00, 0.00] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); not used for the verdict.
    gaps dropped: any-severity +13.5 [+8.6, +18.5] on 141 bugs, blocking +3.5 [0.0, +7.3].
    gaps dropped (clean PRs): any-severity false alarms per clean PR 2.35 vs 0.65 on 23 clean PRs: +1.70 [1.22, 2.22] (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.04 vs 0.04 on 23 clean PRs: 0.00 [-0.13, 0.13] (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); sensitivity only.
  installed minus plain (intention-to-treat):
    any-severity catch 25.5% vs 22.0% on 141 bugs in 83 repos: +3.5 points [-2.1, +9.6], p 0.328.
    blocking-only catch (secondary) 6.4% vs 7.1% on 141 bugs in 83 repos: -0.7 points [-3.7, +2.3], p 1.000.
    per-protocol sensitivity (installed opened skill on 49/141 bugs, activation 34.8%): any-severity 30.6% vs 16.3% on 49 bugs in 40 repos: +14.3 points [+2.1, +26.4], p 0.062; blocking +2.0 points [0.0, +6.3], p 1.000.
    location-only catch (secondary): any-severity +5.0 [-2.3, +12.7], blocking +0.7 [-3.4, +4.8].
    any-severity false alarms per clean PR (distinct places outside break zones) 1.13 vs 0.65 on 23 clean PRs: +0.48 [0.22, 0.78], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    mean findings per clean PR 1.61 vs 1.09 on 23 clean PRs: +0.52 [0.00, 1.22].
    clean-PR any-finding rate (outside break zones) 52.2% vs 39.1% on 23 clean PRs: +13.0 points [0.0, +26.1].
    mean findings per bug PR 3.04 vs 2.43 on 141 bug PRs: +0.61 [0.36, 0.88].
    blocking false alarms per clean PR 0.04 vs 0.04 on 23 clean PRs: 0.00 [-0.13, 0.13], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    sensitivity, strict subset (clean PRs no breaker broke): any-severity false alarms per clean PR 1.00 vs 0.60 on 5 clean PRs: +0.40 [0.00, 0.80] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.00 vs 0.00 on 5 clean PRs: 0.00 [0.00, 0.00] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); not used for the verdict.
    gaps dropped: any-severity +3.6 [-2.1, +9.8] on 139 bugs, blocking -0.7 [-3.8, +2.3].
    gaps dropped (clean PRs): any-severity false alarms per clean PR 1.18 vs 0.68 on 22 clean PRs: +0.50 [0.23, 0.82] (22 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.05 vs 0.05 on 22 clean PRs: 0.00 [-0.14, 0.14] (22 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); sensitivity only.
  told vs plain-1 ($6.02 vs $0.34 per unit): any-severity +13.5 [+8.6, +18.5], blocking +3.5 [0.0, +7.3], any-severity false alarms 1.70, blocking false alarms 0.00.
  told vs plain-2 ($6.02 vs $0.69 per unit): any-severity +10.6 [+6.1, +15.4], blocking +3.5 [0.0, +7.3], any-severity false alarms 1.52, blocking false alarms -0.04.
  told vs plain-3 ($6.02 vs $1.04 per unit): any-severity +9.9 [+5.5, +14.6], blocking +2.8 [-0.8, +6.9], any-severity false alarms 0.96, blocking false alarms -0.04.
  told vs plain-4 ($6.02 vs $1.39 per unit): any-severity +6.4 [+2.2, +10.7], blocking +2.1 [-2.1, +6.4], any-severity false alarms 0.83, blocking false alarms -0.04.
  headroom (any): 25 of 141 bugs can tell arms apart, 26 caught by every arm, 90 by none.
  headroom (blocking): 11 of 141 bugs can tell arms apart, 6 caught by every arm, 124 by none.
  verdict: INCONCLUSIVE (any-severity catch rose, but a guardrail can't be read: any-severity guardrail (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking guard (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet)).

H2 (codex, openai:gpt-6.2-sol, primary):
  exposure gate (told opened the skill in at least 90% of sessions): pass
  plain: 164 sessions, gaps 0.6%, blocking rate (model trait) 72.2%, 10 any-severity findings (20.4% of them) and 8 blocking findings on clean PRs neutral in break zones (40.0% of them), $0.23 per session, $0.91 per caught bug.
  installed: 164 sessions, gaps 0.6%, activation 99.4% (163/164), blocking rate (model trait) 73.7%, 11 any-severity findings (24.4% of them) and 8 blocking findings on clean PRs neutral in break zones (40.0% of them), $0.66 per session, $2.54 per caught bug.
  told: 164 sessions, gaps 3.7%, activation 100.0% (164/164), blocking rate (model trait) 56.2%, 19 any-severity findings (21.8% of them) and 12 blocking findings on clean PRs neutral in break zones (46.2% of them), $3.28 per session, $11.34 per caught bug.
  told minus plain:
    any-severity catch (primary) 30.5% vs 27.0% on 141 bugs in 83 repos: +3.5 points [-1.4, +8.7], p 0.274, Holm 0.274.
    blocking-only catch (secondary) 27.7% vs 24.1% on 141 bugs in 83 repos: +3.5 points [-0.8, +8.2], p 0.225.
    location-only catch (secondary): any-severity +10.6 [+3.6, +18.3], blocking +12.1 [+5.1, +19.4].
    any-severity false alarms per clean PR (distinct places outside break zones) 2.52 vs 1.43 on 23 clean PRs: +1.09 [0.70, 1.52], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    mean findings per clean PR 3.78 vs 2.13 on 23 clean PRs: +1.65 [0.96, 2.39].
    clean-PR any-finding rate (outside break zones) 87.0% vs 65.2% on 23 clean PRs: +21.7 points [+4.3, +39.1].
    mean findings per bug PR 8.16 vs 4.40 on 141 bug PRs: +3.75 [3.26, 4.25].
    blocking false alarms per clean PR 0.57 vs 0.43 on 23 clean PRs: +0.13 [-0.17, 0.39], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    sensitivity, strict subset (clean PRs no breaker broke): any-severity false alarms per clean PR 2.40 vs 1.60 on 5 clean PRs: +0.80 [0.00, 1.60] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.60 vs 0.20 on 5 clean PRs: +0.40 [0.00, 0.80] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); not used for the verdict.
    gaps dropped: any-severity +5.9 [+0.8, +11.5] on 135 bugs, blocking +5.9 [+0.8, +11.7].
    gaps dropped (clean PRs): any-severity false alarms per clean PR 2.64 vs 1.50 on 22 clean PRs: +1.14 [0.73, 1.59] (22 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.59 vs 0.45 on 22 clean PRs: +0.14 [-0.18, 0.41] (22 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); sensitivity only.
  installed minus plain (intention-to-treat):
    any-severity catch 27.7% vs 27.0% on 141 bugs in 83 repos: +0.7 points [-2.2, +3.9], p 1.000.
    blocking-only catch (secondary) 25.5% vs 24.1% on 141 bugs in 83 repos: +1.4 points [-2.0, +5.0], p 0.692.
    per-protocol sensitivity (installed opened skill on 140/141 bugs, activation 99.3%): any-severity 27.9% vs 27.1% on 140 bugs in 83 repos: +0.7 points [-2.3, +3.9], p 1.000; blocking +1.4 points [-2.0, +5.0], p 0.692.
    location-only catch (secondary): any-severity 0.0 [-5.2, +5.3], blocking +4.3 [-0.7, +9.7].
    any-severity false alarms per clean PR (distinct places outside break zones) 1.30 vs 1.43 on 23 clean PRs: -0.13 [-0.52, 0.22], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    mean findings per clean PR 1.96 vs 2.13 on 23 clean PRs: -0.17 [-0.65, 0.26].
    clean-PR any-finding rate (outside break zones) 56.5% vs 65.2% on 23 clean PRs: -8.7 points [-26.1, +8.7].
    mean findings per bug PR 4.80 vs 4.40 on 141 bug PRs: +0.40 [0.20, 0.60].
    blocking false alarms per clean PR 0.48 vs 0.43 on 23 clean PRs: +0.04 [-0.13, 0.22], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    sensitivity, strict subset (clean PRs no breaker broke): any-severity false alarms per clean PR 1.20 vs 1.60 on 5 clean PRs: -0.40 [-1.20, 0.00] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.40 vs 0.20 on 5 clean PRs: +0.20 [0.00, 0.60] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); not used for the verdict.
    gaps dropped: any-severity +0.7 [-2.3, +3.9] on 140 bugs, blocking +1.4 [-2.0, +5.0].
    gaps dropped (clean PRs): any-severity false alarms per clean PR 1.36 vs 1.50 on 22 clean PRs: -0.14 [-0.55, 0.23] (22 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.50 vs 0.45 on 22 clean PRs: +0.05 [-0.14, 0.23] (22 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); sensitivity only.
  headroom (any): 17 of 141 bugs can tell arms apart, 32 caught by every arm, 92 by none.
  headroom (blocking): 17 of 141 bugs can tell arms apart, 28 caught by every arm, 96 by none.
  verdict: INCONCLUSIVE (any-severity catch did not pass (any-severity range [-1.4, 8.7] points, Holm p 0.274); one "Why null?" cycle follows).

H3 (qm, anthropic:claude-opus-5-5, descriptive):
  plain: 164 sessions, gaps 1.8%, blocking rate (model trait) 13.9%, 5 any-severity findings (20.8% of them) and 0 blocking findings on clean PRs neutral in break zones (0.0% of them), $0.13 per session, $0.78 per caught bug.
  H3 plain minus H1 plain on the same units, paired by bug (secondary harness row, outside Holm):
    any-severity catch 17.0% vs 22.0% on 141 bugs in 83 repos: -5.0 points [-11.2, +1.4], p 0.191.
    blocking-only catch (secondary) 5.0% vs 7.1% on 141 bugs in 83 repos: -2.1 points [-6.4, +2.0], p 0.512.
    location-only catch (secondary): any-severity -7.1 [-16.0, +2.0], blocking -2.8 [-7.6, +2.0].
    any-severity false alarms per clean PR (distinct places outside break zones) 0.70 vs 0.65 on 23 clean PRs: +0.04 [-0.30, 0.39], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    mean findings per clean PR 1.04 vs 1.09 on 23 clean PRs: -0.04 [-0.52, 0.43].
    clean-PR any-finding rate (outside break zones) 34.8% vs 39.1% on 23 clean PRs: -4.3 points [-21.7, +13.0].
    mean findings per bug PR 1.92 vs 2.43 on 141 bug PRs: -0.50 [-0.74, -0.26].
    blocking false alarms per clean PR 0.09 vs 0.04 on 23 clean PRs: +0.04 [-0.09, 0.22], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    sensitivity, strict subset (clean PRs no breaker broke): any-severity false alarms per clean PR 0.80 vs 0.60 on 5 clean PRs: +0.20 [0.00, 0.60] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.20 vs 0.00 on 5 clean PRs: +0.20 [0.00, 0.60] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); not used for the verdict.
    gaps dropped: any-severity -4.3 [-10.6, +1.7] on 138 bugs, blocking -2.2 [-6.6, +2.0].
    gaps dropped (clean PRs): any-severity false alarms per clean PR 0.70 vs 0.65 on 23 clean PRs: +0.04 [-0.30, 0.39] (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.09 vs 0.04 on 23 clean PRs: +0.04 [-0.09, 0.22] (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); sensitivity only.
  headroom (any): 0 of 141 bugs can tell arms apart, 24 caught by every arm, 117 by none.
  headroom (blocking): 0 of 141 bugs can tell arms apart, 7 caught by every arm, 134 by none.
  verdict: NO VERDICT (H3 has no gstack verdict, because its edition never activated unasked (R139)).

H4 (claude-code, particle:particle-1, primary):
  exposure gate (told opened the skill in at least 90% of sessions): pass
  plain: 164 sessions, gaps 4.3%, CONTAMINATED: 2 sessions read a gstack file, blocking rate (model trait) 14.2%, 4 any-severity findings (16.7% of them) and 0 blocking findings on clean PRs neutral in break zones (no blocking findings on clean PRs), $0.23 per session, $1.21 per caught bug.
  told: 164 sessions, gaps 10.4% (FLAGGED), activation 100.0% (164/164), blocking rate (model trait) 12.2%, 12 any-severity findings (13.0% of them) and 3 blocking findings on clean PRs neutral in break zones (37.5% of them), $3.26 per session, $11.12 per caught bug.
  told minus plain:
    any-severity catch (primary) 31.9% vs 20.6% on 141 bugs in 83 repos: +11.3 points [+5.3, +17.9], p 0.0010, Holm 0.0020.
    blocking-only catch (secondary) 14.9% vs 5.7% on 141 bugs in 83 repos: +9.2 points [+5.0, +13.9], p 0.00050.
    location-only catch (secondary): any-severity +27.0 [+17.8, +35.9], blocking +12.8 [+7.6, +18.2].
    any-severity false alarms per clean PR (distinct places outside break zones) 2.43 vs 0.78 on 23 clean PRs: +1.65 [0.96, 2.35], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    mean findings per clean PR 4.00 vs 1.04 on 23 clean PRs: +2.96 [1.96, 3.96].
    clean-PR any-finding rate (outside break zones) 78.3% vs 43.5% on 23 clean PRs: +34.8 points [+8.7, +60.9].
    mean findings per bug PR 7.42 vs 2.22 on 141 bug PRs: +5.20 [4.36, 6.07].
    blocking false alarms per clean PR 0.17 vs 0.00 on 23 clean PRs: +0.17 [0.04, 0.35], not read (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet).
    sensitivity, strict subset (clean PRs no breaker broke): any-severity false alarms per clean PR 1.80 vs 0.80 on 5 clean PRs: +1.00 [0.20, 1.80] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.00 vs 0.00 on 5 clean PRs: 0.00 [0.00, 0.00] (5 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); not used for the verdict.
    gaps dropped: any-severity +14.3 [+7.1, +21.6] on 119 bugs, blocking +10.9 [+6.0, +16.2].
    gaps dropped (clean PRs): any-severity false alarms per clean PR 2.55 vs 0.77 on 22 clean PRs: +1.77 [1.09, 2.45] (22 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking false alarms per clean PR 0.18 vs 0.00 on 22 clean PRs: +0.18 [0.05, 0.36] (22 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); sensitivity only.
  headroom (any): 22 of 141 bugs can tell arms apart, 26 caught by every arm, 93 by none.
  headroom (blocking): 13 of 141 bugs can tell arms apart, 8 caught by every arm, 120 by none.
  gap flag: told has 10.4% gap sessions.
  verdict: INCONCLUSIVE (any-severity catch rose, but a guardrail can't be read: any-severity guardrail (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet); blocking guard (23 clean PRs left, fewer than the 40 the guard needs; 5 blocking flags across all arms have no completed execution check yet)).
