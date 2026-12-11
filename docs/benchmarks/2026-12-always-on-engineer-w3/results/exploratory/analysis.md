# Always-on engineer analysis (final)

## anthropic:claude-opus-5-5

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | -0.030 | -0.094 to +0.000 | 6 | 0.175 | 0.500 | 0.526 |
| both minus plain (primary) | repeats | -1.333 | -4.000 to +0.000 | 6 | 0.363 | 1.000 | 0.726 |
| both minus plain (primary) | conv_after_feedback | +0.018 | -0.045 to +0.100 | 6 | 0.663 | 1.000 | 0.726 |
| gstack minus plain (secondary) | solved | -0.029 | -0.087 to +0.000 | 6 | 0.175 | 0.500 | 0.526 |
| gbrain minus plain (secondary) | solved | -0.029 | -0.108 to +0.043 | 6 | 0.330 | 0.375 | 0.660 |
| both minus best_single (secondary) | solved | -0.015 | -0.061 to +0.000 | 6 | 0.363 | 1.000 | 0.660 |
| both minus plain (descriptive) | regressions | -298.761 | -1269.354 to +35.897 | 6 | 0.378 | 0.625 | 1.000 |
| gstack minus plain (descriptive) | regressions | +0.000 | +0.000 to +0.000 | 6 | 1.000 | 1.000 | 1.000 |
| gbrain minus plain (descriptive) | regressions | -307.881 | -1269.385 to +0.029 | 6 | 0.363 | 0.250 | 1.000 |
| both minus plain (tickets_7_to_12) | solved | +0.000 | +0.000 to +0.000 | 6 | 1.000 | 1.000 | 1.000 |
| both minus plain (uncoupled_only) | solved | -0.033 | -0.100 to +0.000 | 6 | 0.175 | 0.500 | 0.526 |
| gstack minus plain (uncoupled_only) | solved | -0.032 | -0.095 to +0.000 | 6 | 0.175 | 0.500 | 0.526 |
| gbrain minus plain (uncoupled_only) | solved | -0.049 | -0.125 to +0.000 | 6 | 0.076 | 0.250 | 0.304 |
| both minus best_single (uncoupled_only) | solved | +0.000 | +0.000 to +0.000 | 6 | 1.000 | 1.000 | 1.000 |
| both minus plain (incomplete_all_fail) | solved | -0.043 | -0.129 to +0.000 | 6 | 0.197 | 0.500 | 0.197 |
| both minus plain (incomplete_all_pass) | solved | +0.000 | -0.072 to +0.070 | 6 | 0.957 | 1.000 | 0.957 |

| Cell against plain | Cost per solved ticket, ratio | 95% range | Extra $ per extra solved ticket | 95% range |
|---|---:|---|---:|---|
| both | 1.50 | 1.24 to 1.98 | n/a | n/a to n/a |
| gbrain | 1.24 | 0.93 to 1.75 | n/a | -7.54 to 10.67 |
| gstack | 1.19 | 1.10 to 1.37 | n/a | n/a to n/a |

## google:gemini-4-neon

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | -0.034 | -0.158 to +0.050 | 6 | 0.394 | 0.750 | 1.000 |
| both minus plain (primary) | repeats | -1.167 | -3.500 to +0.000 | 6 | 0.363 | 1.000 | 1.000 |
| both minus plain (primary) | conv_after_feedback | -0.002 | -0.056 to +0.050 | 6 | 0.949 | 1.000 | 1.000 |
| gstack minus plain (secondary) | solved | -0.031 | -0.125 to +0.048 | 6 | 0.451 | 0.500 | 0.902 |
| gbrain minus plain (secondary) | solved | +0.000 | -0.088 to +0.100 | 6 | 0.945 | 1.000 | 0.945 |
| both minus best_single (secondary) | solved | -0.051 | -0.167 to +0.000 | 6 | 0.259 | 0.500 | 0.776 |
| both minus plain (descriptive) | regressions | +103.492 | +0.029 to +397.089 | 6 | 0.288 | 0.125 | 0.865 |
| gstack minus plain (descriptive) | regressions | +0.000 | +0.000 to +0.000 | 6 | 1.000 | 1.000 | 1.000 |
| gbrain minus plain (descriptive) | regressions | +0.000 | +0.000 to +0.000 | 6 | 1.000 | 1.000 | 1.000 |
| both minus plain (tickets_7_to_12) | solved | +0.000 | -0.167 to +0.160 | 5 | 1.000 | 1.000 | 1.000 |
| both minus plain (uncoupled_only) | solved | -0.038 | -0.170 to +0.060 | 6 | 0.438 | 0.750 | 1.000 |
| gstack minus plain (uncoupled_only) | solved | -0.034 | -0.136 to +0.058 | 6 | 0.536 | 0.750 | 1.000 |
| gbrain minus plain (uncoupled_only) | solved | +0.000 | -0.097 to +0.119 | 6 | 0.917 | 1.000 | 1.000 |
| both minus best_single (uncoupled_only) | solved | -0.058 | -0.184 to +0.000 | 6 | 0.235 | 0.500 | 0.942 |
| both minus plain (incomplete_all_fail) | solved | -0.086 | -0.290 to +0.043 | 6 | 0.375 | 0.750 | 0.375 |
| both minus plain (incomplete_all_pass) | solved | +0.014 | -0.086 to +0.103 | 6 | 0.727 | 1.000 | 0.727 |

| Cell against plain | Cost per solved ticket, ratio | 95% range | Extra $ per extra solved ticket | 95% range |
|---|---:|---|---:|---|
| both | 1.41 | 0.93 to 2.56 | n/a | -12.51 to 25.33 |
| gbrain | 1.02 | 0.82 to 1.22 | 8.99 | -0.20 to 13.62 |
| gstack | 1.19 | 0.96 to 1.46 | n/a | 2.48 to 20.23 |

