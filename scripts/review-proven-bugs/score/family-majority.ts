// Family-weighted panel majority (org rule R138, 2026-11-30): one vote per provider family, so two models from the
// same family split its vote (Gemini 4 Neon and Gemini 4 Carbon get 0.5 each), and a label wins only with a strict
// majority of the family weight cast; anything else is a tie. This is the algorithm of familyWeightedMajority in the
// org skill cross-modal-eval (references/lib/frontier-models.mjs, checked against sha256 76ebc09d5fb6...), ported
// here because this repository cannot import the skill's files. The only change: the skill looks providers up in
// its model roster, and this takes the lookup as a function. tests/review-proven-bugs/judge-check.test.ts runs both
// side by side on every three-voter combination when the skill is on the machine.

export interface Vote { modelId: string; label: string }
export interface FamilyMajority { winner: string; familyScores: Record<string, number>; rawCounts: Record<string, number>; tie: boolean }

export function familyWeightedMajority(votes: readonly Vote[], providerOf: (modelId: string) => string): FamilyMajority {
  const resolved = votes.map((v) => ({ ...v, provider: providerOf(v.modelId) }));
  const famCounts: Record<string, number> = {};
  for (const v of resolved) famCounts[v.provider] = (famCounts[v.provider] || 0) + 1;
  const familyScores: Record<string, number> = {};
  const rawCounts: Record<string, number> = {};
  let totalWeight = 0;
  for (const v of resolved) {
    const w = 1 / famCounts[v.provider]!;
    familyScores[v.label] = (familyScores[v.label] || 0) + w;
    rawCounts[v.label] = (rawCounts[v.label] || 0) + 1;
    totalWeight += w;
  }
  const ranked = Object.entries(familyScores).sort((a, b) => b[1] - a[1]);
  const [topLabel, topScore] = ranked[0] || [null, 0];
  const strictMajority = topLabel !== null && topScore > totalWeight / 2 + 1e-9;
  return { winner: strictMajority ? topLabel! : 'cant_tell', familyScores, rawCounts, tie: !strictMajority };
}
