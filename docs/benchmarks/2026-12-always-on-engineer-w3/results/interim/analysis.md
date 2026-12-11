# Always-on engineer analysis (half-way look)

## anthropic:claude-opus-5-5

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | -0.030 | -0.094 to +0.000 | 6 | 0.175 | 0.500 | 0.526 |
| both minus plain (primary) | repeats | -1.333 | -4.000 to +0.000 | 6 | 0.363 | 1.000 | 0.726 |
| both minus plain (primary) | conv_after_feedback | +0.018 | -0.045 to +0.100 | 6 | 0.663 | 1.000 | 0.726 |

Half-way look: stop for a win False; futility flag (non-binding) True.

## google:gemini-4-neon

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | -0.034 | -0.157 to +0.050 | 6 | 0.394 | 0.750 | 1.000 |
| both minus plain (primary) | repeats | -1.167 | -3.500 to +0.000 | 6 | 0.363 | 1.000 | 1.000 |
| both minus plain (primary) | conv_after_feedback | -0.002 | -0.056 to +0.050 | 6 | 0.949 | 1.000 | 1.000 |

Half-way look: stop for a win False; futility flag (non-binding) False.

