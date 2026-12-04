# Always-on engineer analysis (half-way look)

## anthropic:claude-opus-5-5

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | +0.010 | -0.059 to +0.087 | 14 | 0.515 | 0.625 | 0.810 |
| both minus plain (primary) | repeats | +1.600 | +0.000 to +4.467 | 15 | 0.270 | 0.250 | 0.810 |
| both minus plain (primary) | conv_after_feedback | +0.032 | -0.027 to +0.086 | 14 | 0.303 | 0.375 | 0.810 |

Half-way look: stop for a win False; futility flag (non-binding) False.

## openai:gpt-6.2-sol

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | -0.041 | -0.104 to +0.014 | 14 | 0.021 | 0.062 | 0.062 |
| both minus plain (primary) | repeats | -0.600 | -1.600 to +0.000 | 15 | 0.219 | 0.255 | 0.438 |
| both minus plain (primary) | conv_after_feedback | +0.019 | -0.013 to +0.061 | 14 | 0.382 | 0.500 | 0.438 |

Half-way look: stop for a win False; futility flag (non-binding) True.

