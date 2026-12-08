# Always-on engineer analysis (final)

## anthropic:claude-opus-5-5

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | +0.000 | -0.207 to +0.179 | 6 | 0.695 | 1.000 | 1.000 |
| both minus plain (primary) | repeats | -2.333 | -7.000 to +0.000 | 6 | 0.363 | 1.000 | 1.000 |
| both minus plain (primary) | conv_after_feedback | +0.000 | +0.000 to +0.000 | 5 | 1.000 | 1.000 | 1.000 |
| gstack minus plain (secondary) | solved | +0.034 | -0.161 to +0.214 | 6 | 0.945 | 1.000 | 1.000 |
| gbrain minus plain (secondary) | solved | +0.043 | -0.070 to +0.159 | 6 | 0.401 | 0.500 | 1.000 |
| both minus best_single (secondary) | solved | -0.037 | -0.154 to +0.000 | 6 | 0.363 | 1.000 | 1.000 |
| both minus plain (descriptive) | regressions | -43.520 | -169.719 to +0.000 | 6 | 0.362 | 0.250 | 1.000 |
| gstack minus plain (descriptive) | regressions | -37.517 | -147.955 to +0.000 | 6 | 0.362 | 0.250 | 1.000 |
| gbrain minus plain (descriptive) | regressions | -23.630 | -92.426 to +0.065 | 6 | 0.362 | 0.375 | 1.000 |
| both minus plain (tickets_7_to_12) | solved | +0.000 | +0.000 to +0.000 | 1 | n/a | 1.000 | 1.000 |
| both minus plain (uncoupled_only) | solved | +0.000 | -0.250 to +0.200 | 6 | 0.695 | 1.000 | 1.000 |
| gstack minus plain (uncoupled_only) | solved | +0.040 | -0.182 to +0.231 | 6 | 0.945 | 1.000 | 1.000 |
| gbrain minus plain (uncoupled_only) | solved | +0.050 | -0.081 to +0.175 | 6 | 0.443 | 0.625 | 1.000 |
| both minus best_single (uncoupled_only) | solved | -0.043 | -0.182 to +0.000 | 6 | 0.363 | 1.000 | 1.000 |
| both minus plain (incomplete_all_fail) | solved | -0.114 | -0.282 to +0.043 | 6 | 0.204 | 0.250 | 0.204 |
| both minus plain (incomplete_all_pass) | solved | +0.171 | +0.000 to +0.338 | 6 | 0.059 | 0.094 | 0.059 |

| Cell against plain | Cost per solved ticket, ratio | 95% range | Extra $ per extra solved ticket | 95% range |
|---|---:|---|---:|---|
| both | 3.26 | 1.72 to 10.27 | n/a | 6.90 to 50.23 |
| gbrain | 0.86 | 0.72 to 1.03 | -1.11 | -4.00 to 0.29 |
| gstack | 2.79 | 1.44 to 8.46 | n/a | 5.53 to 46.46 |

## google:gemini-4-neon

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | +0.019 | -0.078 to +0.129 | 6 | 0.656 | 1.000 | 1.000 |
| both minus plain (primary) | repeats | +0.000 | -0.500 to +0.500 | 6 | 1.000 | 1.000 | 1.000 |
| both minus plain (primary) | conv_after_feedback | +0.024 | +0.000 to +0.069 | 5 | 0.324 | 0.500 | 0.973 |
| gstack minus plain (secondary) | solved | -0.060 | -0.143 to +0.000 | 6 | 0.078 | 0.250 | 0.235 |
| gbrain minus plain (secondary) | solved | +0.000 | -0.063 to +0.063 | 6 | 1.000 | 1.000 | 1.000 |
| both minus best_single (secondary) | solved | +0.022 | -0.045 to +0.127 | 6 | 0.363 | 1.000 | 0.726 |
| both minus plain (descriptive) | regressions | -0.075 | -0.238 to +0.000 | 6 | 0.235 | 0.500 | 0.706 |
| gstack minus plain (descriptive) | regressions | -0.060 | -0.235 to +0.000 | 6 | 0.287 | 0.500 | 0.706 |
| gbrain minus plain (descriptive) | regressions | +0.000 | -0.070 to +0.066 | 6 | 0.879 | 1.000 | 0.879 |
| both minus plain (tickets_7_to_12) | solved | +0.000 | -0.200 to +0.167 | 5 | 0.815 | 1.000 | 0.815 |
| both minus plain (uncoupled_only) | solved | +0.022 | -0.089 to +0.146 | 6 | 0.637 | 1.000 | 1.000 |
| gstack minus plain (uncoupled_only) | solved | -0.067 | -0.160 to +0.000 | 6 | 0.076 | 0.250 | 0.302 |
| gbrain minus plain (uncoupled_only) | solved | +0.000 | -0.070 to +0.074 | 6 | 0.903 | 1.000 | 1.000 |
| both minus best_single (uncoupled_only) | solved | +0.024 | -0.053 to +0.140 | 6 | 0.363 | 1.000 | 1.000 |
| both minus plain (incomplete_all_fail) | solved | -0.086 | -0.250 to +0.058 | 6 | 0.275 | 0.500 | 0.275 |
| both minus plain (incomplete_all_pass) | solved | +0.071 | -0.042 to +0.194 | 6 | 0.174 | 0.188 | 0.174 |

| Cell against plain | Cost per solved ticket, ratio | 95% range | Extra $ per extra solved ticket | 95% range |
|---|---:|---|---:|---|
| both | 1.73 | 1.48 to 2.25 | n/a | 23.47 to 96.07 |
| gbrain | 1.24 | 1.12 to 1.38 | n/a | 10.71 to 41.92 |
| gstack | 1.87 | 1.41 to 2.35 | n/a | n/a to n/a |

