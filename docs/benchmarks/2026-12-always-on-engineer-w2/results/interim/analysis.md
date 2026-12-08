# Always-on engineer analysis (half-way look)

## anthropic:claude-opus-5-5

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | +0.000 | -0.207 to +0.179 | 6 | 0.695 | 1.000 | 1.000 |
| both minus plain (primary) | repeats | -2.333 | -7.000 to +0.000 | 6 | 0.363 | 1.000 | 1.000 |
| both minus plain (primary) | conv_after_feedback | +0.000 | +0.000 to +0.000 | 5 | 1.000 | 1.000 | 1.000 |

Half-way look: stop for a win False; futility flag (non-binding) False.

## google:gemini-4-neon

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | +0.019 | -0.078 to +0.129 | 6 | 0.656 | 1.000 | 1.000 |
| both minus plain (primary) | repeats | +0.000 | -0.500 to +0.500 | 6 | 1.000 | 1.000 | 1.000 |
| both minus plain (primary) | conv_after_feedback | +0.024 | +0.000 to +0.069 | 5 | 0.324 | 0.500 | 0.973 |

Half-way look: stop for a win False; futility flag (non-binding) False.

