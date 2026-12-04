# Always-on engineer analysis (final)

## anthropic:claude-opus-5-5

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | +0.010 | -0.059 to +0.087 | 14 | 0.515 | 0.625 | 0.810 |
| both minus plain (primary) | repeats | +1.600 | +0.000 to +4.467 | 15 | 0.270 | 0.250 | 0.810 |
| both minus plain (primary) | conv_after_feedback | +0.032 | -0.027 to +0.086 | 14 | 0.303 | 0.375 | 0.810 |
| gstack minus plain (secondary) | solved | +0.021 | -0.055 to +0.102 | 15 | 0.426 | 0.440 | 0.426 |
| gbrain minus plain (secondary) | solved | +0.038 | -0.011 to +0.099 | 14 | 0.098 | 0.250 | 0.196 |
| both minus best_single (secondary) | solved | -0.061 | -0.129 to +0.000 | 14 | 0.022 | 0.062 | 0.066 |
| plain-told minus plain (descriptive) | solved | +0.009 | -0.041 to +0.066 | 15 | 0.457 | 0.745 | 1.000 |
| qm minus plain (descriptive) | solved | +0.019 | -0.048 to +0.093 | 15 | 0.349 | 0.370 | 1.000 |
| both minus plain (descriptive) | regressions | +0.904 | -0.104 to +4.148 | 14 | 0.367 | 0.812 | 1.000 |
| gstack minus plain (descriptive) | regressions | -0.074 | -0.200 to -0.010 | 15 | 0.088 | 0.058 | 0.439 |
| gbrain minus plain (descriptive) | regressions | +0.000 | -0.071 to +0.101 | 14 | 0.958 | 1.000 | 1.000 |
| both minus plain (tickets_7_to_12) | solved | +0.000 | -0.111 to +0.111 | 8 | 1.000 | 1.000 | 1.000 |
| both minus plain (uncoupled_only) | solved | +0.000 | -0.078 to +0.090 | 13 | 0.821 | 1.000 | 1.000 |
| gstack minus plain (uncoupled_only) | solved | +0.013 | -0.080 to +0.115 | 14 | 0.598 | 0.625 | 1.000 |
| gbrain minus plain (uncoupled_only) | solved | +0.035 | -0.024 to +0.105 | 13 | 0.179 | 0.500 | 0.536 |
| both minus best_single (uncoupled_only) | solved | -0.074 | -0.156 to +0.000 | 13 | 0.022 | 0.062 | 0.086 |
| both minus plain (incomplete_all_fail) | solved | +0.068 | -0.011 to +0.159 | 15 | 0.094 | 0.136 | 0.094 |
| both minus plain (incomplete_all_pass) | solved | -0.028 | -0.126 to +0.062 | 15 | 0.512 | 0.541 | 0.512 |

| Cell against plain | Cost per solved ticket, ratio | 95% range | Extra $ per extra solved ticket | 95% range |
|---|---:|---|---:|---|
| both | 3.04 | 2.18 to 3.89 | 32.36 | 15.79 to 189.62 |
| gbrain | 0.85 | 0.69 to 1.02 | -1.22 | -9.84 to 2.27 |
| gstack | 3.69 | 2.92 to 4.45 | 100.91 | 28.56 to 413.88 |
| plain-told | 0.99 | 0.75 to 1.18 | 3.04 | 1.71 to 14.73 |
| qm | 1.64 | 1.42 to 1.84 | 17.38 | 9.34 to 64.68 |

## openai:gpt-6.2-sol

| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |
|---|---|---:|---|---:|---:|---:|---:|
| both minus plain (primary) | solved | -0.041 | -0.105 to +0.015 | 14 | 0.021 | 0.062 | 0.062 |
| both minus plain (primary) | repeats | -0.600 | -1.600 to +0.000 | 15 | 0.219 | 0.255 | 0.438 |
| both minus plain (primary) | conv_after_feedback | +0.019 | -0.013 to +0.061 | 14 | 0.382 | 0.500 | 0.438 |
| gstack minus plain (secondary) | solved | +0.023 | -0.050 to +0.102 | 15 | 0.188 | 0.247 | 0.377 |
| gbrain minus plain (secondary) | solved | +0.000 | -0.039 to +0.039 | 14 | 0.954 | 1.000 | 0.954 |
| both minus best_single (secondary) | solved | -0.070 | -0.151 to +0.000 | 14 | 0.044 | 0.062 | 0.131 |
| both minus plain (descriptive) | regressions | +9.132 | -0.149 to +39.764 | 14 | 0.323 | 0.172 | 0.645 |
| gstack minus plain (descriptive) | regressions | -0.103 | -0.480 to +0.104 | 15 | 0.376 | 0.493 | 0.645 |
| gbrain minus plain (descriptive) | regressions | -0.096 | -0.365 to +0.040 | 14 | 0.179 | 0.312 | 0.538 |
| both minus plain (tickets_7_to_12) | solved | -0.045 | -0.174 to +0.064 | 11 | 0.233 | 0.375 | 0.233 |
| both minus plain (uncoupled_only) | solved | -0.048 | -0.120 to +0.018 | 13 | 0.020 | 0.062 | 0.079 |
| gstack minus plain (uncoupled_only) | solved | +0.027 | -0.062 to +0.123 | 14 | 0.221 | 0.250 | 0.442 |
| gbrain minus plain (uncoupled_only) | solved | +0.000 | -0.045 to +0.043 | 13 | 0.950 | 1.000 | 0.950 |
| both minus best_single (uncoupled_only) | solved | -0.072 | -0.158 to +0.000 | 13 | 0.035 | 0.062 | 0.104 |
| both minus plain (incomplete_all_fail) | solved | -0.085 | -0.174 to -0.017 | 15 | 0.032 | 0.016 | 0.032 |
| both minus plain (incomplete_all_pass) | solved | +0.062 | -0.017 to +0.159 | 15 | 0.116 | 0.113 | 0.116 |

| Cell against plain | Cost per solved ticket, ratio | 95% range | Extra $ per extra solved ticket | 95% range |
|---|---:|---|---:|---|
| both | 3.87 | 3.23 to 4.82 | n/a | n/a to n/a |
| gbrain | 1.16 | 1.03 to 1.31 | n/a | 1.94 to 19.53 |
| gstack | 2.98 | 2.35 to 3.92 | n/a | n/a to n/a |

