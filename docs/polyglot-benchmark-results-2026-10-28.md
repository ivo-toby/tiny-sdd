# Polyglot benchmark results

**Date:** 2026-10-28
**Issue:** #148
**Run:** `main`, Aider polyglot at `7e0611e`, 207 oracle-checked exercises, one repeat
**Worker:** TinySDD Pi worker (Pi 1.0.0), one attempt plus one revision with the test output, tests in offline Docker

## Summary

- **Generic instructions do not make small models better.** 7 instruction candidates across 5 models were confirmed on holdout. None was kept: screen gains of 2 to 4 points disappeared or turned negative.
- **Limits matter more than instructions.** Raising the token limit and the worker timeout raised pass@1 by 2.5 to 4.8 points on every model tried.
- **The revision round is the strongest mechanism measured.** One retry with the test output adds 9 to 22 points (pass@1 to pass@2) on every model.
- **Model choice is a speed/quality trade-off.** qwen38nextflash is best (86.5% pass@1, 2.0 min per task). On Titan, muselim is strongest (84.5%) but slow (7.9 min); qwen38pi is fastest (1.6 min) at 70.0%.

The original goal was a library of profile instructions that makes each model behave better. The data says that does not work for generic behaviour. Follow-up work moves to limits, worker selection per slice (#164) and the quality of the per-slice context.

## Method

Each exercise is split once into **discovery** and **holdout**. Instruction candidates are written only from discovery failures. A candidate that beats a fresh baseline rerun on the discovery screen is confirmed once on holdout. It is kept only if pass@1 improves by more than 5 points and no language drops (veto). Holdout failures were never inspected. pass@1 is the primary metric; pass@2 is reported.

Noise between repeats is about ±3 points. Every number below is a single repeat.

## Baselines

| Model (host) | pass@1 | pass@2 | min/task |
| --- | ---: | ---: | ---: |
| qwen38nextflash (randal) | 86.5% | 97.1% | 2.0 |
| muselim (Titan, 20 min timeout) | 84.5% | 93.7% | 7.9 |
| inkling2sq20 (Titan, 2026-11-28, Pi 1.5.2) | 82.6% | 95.2% | 2.4 |
| muse (Titan) | 79.7% | 91.8% | 7.8 |
| gemma26lim (Titan, 32k tokens, 20 min) | 78.3% | 94.2% | 9 |
| gemma26 (Titan) | 75.8% | 88.4% | 6.0 |
| glimmer15 (Titan, 2026-12-21, Pi 1.5.2, 20 min) | 86.0% | 97.6% | 0.9 |
| qwen4xh (Titan, 2026-12-07, Pi 1.5.2, reasoning effort xhigh) | 80.7% | 93.2% | 3.2 |
| caveling (Titan, 2026-12-07, Pi 1.5.2) | 79.2% | 96.1% | 1.4 |
| qwen4 (Titan, 2026-12-06, Pi 1.5.2, thinking high) | 71.5% | 88.4% | 1.3 |
| qwen38pi (Titan) | 70.0% | 86.5% | 1.6 |
| flint (Titan, 188 exercises, no Rust) | 69.7% | 87.8% | 6.2 |
| qwen38q3 (Titan) | 69.6% | 84.5% | 3.4 |
| qwen38q4s (Titan) | 69.1% | 87.9% | 2.7 |
| qwen36mt32 (Titan, 32k tokens) | 66.7% | 87.0% | 2.7 |
| qwen36 (Titan) | 63.3% | 81.2% | 2.7 |
| north (Titan) | 52.7% | 74.9% | 9.3 |

The inkling2sq20 row was added on 2026-11-28 and the qwen4 row on 2026-12-06 the caveling and qwen4xh rows on 2026-12-07 and the glimmer15 row on 2026-12-21; see [later runs](#later-run-inkling2sq20-2026-11-28). The other rows used Pi 1.0.0.

Defaults are 16k output tokens and a 10-minute worker timeout. The `randal` route name says Qwen3.6 but serves Qwen3.8-Next-Flash.

## Looser limits

| Variant | Change | pass@1 | pass@2 | Effect |
| --- | --- | --- | --- | --- |
| muselim | timeout 10 → 20 min | 84.5% vs 79.7% | 93.7% vs 91.8% | worker timeouts 37 → 2, same speed |
| gemma26lim | 32k tokens, timeout 20 min | 78.3% vs 75.8% | 94.2% vs 88.4% | worker timeouts 3 → 0, 9 vs 6 min per task |
| qwen36mt32 | 16k → 32k tokens | 66.7% vs 63.3% | 87.0% vs 81.2% | pass@1 within noise, pass@2 clearly up |

Before the change, a limit caused 12 of 35 qwen36 discovery failures, 10 of 22 for gemma26 and 11 of 20 for muse.

## Instruction candidates on holdout

| Model | Candidate | Holdout pass@1 (candidate vs baseline) | Decision |
| --- | --- | --- | --- |
| muselim | `muse-o2-trace-edges` | 76.0% vs 81.7% (−5.8) | rejected; cpp and go drop |
| gemma26lim | `gemma26-o2-existing-api` | 76.9% vs 75.0% (+1.9) | rejected; below +5 |
| qwen36mt32 | `qwen36-o2-error-cases` | 64.4% vs 70.2% (−5.8) | rejected; java and python drop |
| qwen38pi | 2 candidates | −1.0 and +1.0 | rejected |
| qwen38nextflash | 2 candidates | +3.8 and +2.9 | rejected; go drops |

The o2 candidates were written by Opus; earlier rounds by the operating session. Candidate texts are in the run's `candidates/` directory. A set written by Haiku was withdrawn before screening.

## Escalation: fast worker first, strong worker on failure

The baselines allow a simulation without new runs. Each exercise is first given to a fast worker (attempt plus revision). Only if that fails does a strong worker get the exercise, and its own baseline result on that exercise counts. Time is the sum of both runs.

| Policy | Solved | min/task | Escalated |
| --- | ---: | ---: | ---: |
| muselim alone | 93.7% | 7.9 | |
| gemma26lim alone | 94.2% | 9.0 | |
| qwen38nextflash alone | 97.1% | 2.0 | |
| qwen38pi → muselim | 97.6% | 3.6 | 28 (13.5%) |
| qwen38pi → gemma26lim | 96.6% | 3.4 | 28 (13.5%) |
| qwen38q4s → muselim | 98.6% | 4.2 | 25 (12.1%) |
| qwen38pi → qwen38nextflash | 98.6% | 2.1 | 28 (13.5%) |

On Titan, escalating from qwen38pi to muselim solves more exercises than muselim alone in less than half the time. Two limits to this simulation: an escalated exercise gets up to four attempts instead of two, and the strong worker does not see why the fast one failed. It does use the strong worker's real result on the same hard exercises, so the correlation between "hard for one" and "hard for the other" is in the numbers. This supports #164.

## Later run: inkling2sq20 (2026-11-28)

A new Titan route, `titan/strata/inkling-2-mini-sq20-128k`, was measured with the same method: baseline only, one repeat, 128k context, 32768 output tokens, thinking medium, 10-minute timeout, one task at a time. This run used Pi 1.5.2, not Pi 1.0.0.

| pass@1 | pass@2 | min/task | cpp | go | java | javascript | python | rust |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 82.6% | 95.2% | 2.4 | 73.1% | 66.7% | 89.7% | 93.8% | 94.1% | 66.7% |

The language columns are pass@1. 197 of 207 exercises passed within two attempts. No instruction candidates were tried for this model.

Among the Titan models, inkling2sq20 has the best speed and quality together: it is 2.4 min per task at 82.6%, where muselim needs 7.9 min for 84.5%. Go and Rust are its weak languages. Because the Pi version differs from the other baselines, the gap to them is not paired and can partly come from Pi. Noise is about ±3 points. The registry card is `profiles/titan-inkling2-mini-sq20-128k-v1.json`.

## Later run: qwen4 (2026-12-06)

Qwen4-35B-A3B on the Titan route `titan/llamacpp/qwen4-35b-a3b-131k` (llama.cpp) was measured with the same method: baseline only, one repeat, 128k context, 32768 output tokens, 10-minute timeout, one task at a time, Pi 1.5.2. Thinking was **high**, not medium: the Qwen4 chat template accepts only low, high and xhigh. It ran as a separate run `qwen4` with the same dataset commit and the same 207 exercises.

| pass@1 | pass@2 | min/task | cpp | go | java | javascript | python | rust |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 71.5% | 88.4% | 1.3 | 76.9% | 55.6% | 84.6% | 87.5% | 55.9% | 58.3% |

The language columns are pass@1. 183 of 207 exercises passed within two attempts, with no harness errors.

qwen4 is the fastest model measured so far, mainly because it writes little: the median first attempt produced 1,100 to 2,400 output tokens depending on the language, and about 40% of its model calls contained no reasoning at all (gateway usage data). Its first attempts are shallow, and the revision round adds 17 points. Two worker timeouts and three exercises that hit the 32768-token limit on both attempts were reasoning loops of about 33k tokens, so a longer timeout would not have helped. Compared with qwen36mt32, the previous Qwen 35B-A3B, pass@1 is about 5 points higher at half the time per task, but the thinking level and Pi version differ, so that comparison is not paired. inkling2sq20 stays clearly better (82.6% at 2.4 min). The registry card is `profiles/titan-qwen4-35b-a3b-131k-v1.json`.

## Later run: caveling (2026-12-07)

Caveling-2-Mini (NVFP4, with a DSpark draft model) on the Titan route `titan/llamacpp/caveling-128k` (llama.cpp) was measured with the same method: baseline only, one repeat, 128k context, 32768 output tokens, thinking medium, 10-minute timeout, one task at a time, Pi 1.5.2. It ran as a separate run `caveling` with the same dataset commit and the same 207 exercises.

| pass@1 | pass@2 | min/task | cpp | go | java | javascript | python | rust |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 79.2% | 96.1% | 1.4 | 88.5% | 61.1% | 87.2% | 87.5% | 79.4% | 66.7% |

caveling has the best pass@2 of the Titan models (96.1%; only qwen38nextflash on randal is higher at 97.1%) and it is almost as fast as qwen4. Compared with inkling2sq20, its predecessor, pass@1 is 3.4 points lower (about the noise level) and pass@2 0.9 points higher, at 1.4 instead of 2.4 min per task. The two runs used the same thinking level and Pi version but a different backend (inkling2sq20 ran on Strata), so the comparison is close to paired but not exact. Against qwen4 it is 7.7 points higher on pass@1 and 7.7 on pass@2 at about the same speed. The median first attempt wrote 1,700 to 3,000 output tokens depending on the language. There was one worker timeout (a reasoning loop of about 29k tokens on python/scale-generator) and no response-token-limit hits. Go and Rust remain the weak languages on pass@1, but the revision round brings Go to 94.4%. The registry card is `profiles/titan-caveling-2-mini-128k-v1.json`.

## Later run: qwen4xh (2026-12-07)

The same Qwen4-35B-A3B route as qwen4, with reasoning effort **xhigh** instead of high and everything else equal (128k context, 32768 output tokens, 10-minute timeout, one task at a time, Pi 1.5.2). TinySDD profiles cannot select xhigh, so the bench maps high to xhigh in the Pi model entry (`thinkingLevelMap`). Titan had no llama.cpp `--reasoning-budget` during this run.

| pass@1 | pass@2 | min/task | cpp | go | java | javascript | python | rust |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 80.7% | 93.2% | 3.2 | 80.8% | 75.0% | 89.7% | 95.8% | 79.4% | 45.8% |

xhigh raises pass@1 by 9.2 points and pass@2 by 4.8 over qwen4 at high, a paired comparison on the same route, Pi version and exercises. The price is time: 3.2 instead of 1.3 min per task, because the median first attempt writes 5,700 to 9,600 output tokens instead of 1,100 to 2,400. Against caveling (79.2 / 96.1 at 1.4 min) pass@1 is 1.5 points higher, within noise, but pass@2 is 2.9 points lower and each task takes more than twice as long. inkling2sq20 (82.6 / 95.2 at 2.4 min) stays ahead on both scores. Rust is the clear weak spot (45.8% pass@1). Fourteen attempts did not complete: 5 worker timeouts and 9 response-token-limit hits. All but one were reasoning loops past 30k tokens, mostly on alphametics and book-store across languages and on several Rust exercises. Of the passing attempts, 15% used more than 16k output tokens summed over the attempt, so a tight reasoning budget could cost passes; a budget would need its own run. The registry card is `profiles/titan-qwen4-35b-a3b-131k-xhigh-v1.json`; its runtime says thinking high, and only the bench's `thinkingLevelMap` turns that into xhigh.

## Later run: glimmer15 (2026-12-21)

Muse Glimmer 1.5 (INT4-Q4_K) on the Titan route `titan/llamacpp/muse-glimmer-1.5-262k-dflash2` (llama.cpp with a dflash2 draft model), with the muselim settings: thinking medium, 128k context, 16k output tokens and a 20-minute timeout. Unlike muselim it ran one task at a time, so minutes per task measure the model alone. Pi 1.5.2.

| pass@1 | pass@2 | min/task | cpp | go | java | javascript | python | rust |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 86.0% | 97.6% | 0.9 | 92.3% | 66.7% | 97.4% | 95.8% | 88.2% | 66.7% |

glimmer15 is the best Titan result so far and the fastest model in the table. Against muselim, its predecessor (84.5 / 93.7 at 7.9 min, two tasks at a time and Pi 1.0.0, so not paired), pass@1 is 1.5 points higher, within noise, pass@2 3.9 points higher, and a task takes 0.9 instead of 7.9 minutes. It matches qwen38nextflash on randal (86.5 / 97.1) and is ahead of every other Titan model on both scores. The median first attempt wrote 1,500 to 2,400 output tokens depending on the language. There were no worker timeouts and one response-token-limit hit (go/wordy). Go and Rust are again the weak languages on pass@1, but the revision round brings both to 91.7% and the other four languages to 100%. Five exercises failed both attempts: go/bottle-song, go/robot-simulator, go/scale-generator, rust/two-bucket and rust/xorcism. The registry card is `profiles/titan-muse-glimmer-1.5-262k-v1.json`.

## Cost

The run took 4,579 results between 2026-10-19 and 2026-10-28: about 324 task-hours on Titan and 23 on randal (sum of task durations; Titan usually ran two tasks at a time). The looser-limit variants and their candidate rounds alone took about 158 task-hours on Titan. No power measurement was taken.

## Caveats

- **Training data:** Exercism exercises are public and probably in the models' training data, and the worker may read the tests. Absolute scores are inflated; the ranking is what carries over.
- **Single repeat:** differences under about 3 points are not reliable.
- **Infrastructure:** a wrong route (207 results) and a datacenter outage on 2026-10-20 (184 results) were removed and rerun. On 2026-10-28 the muse route timed out for about an hour; 3 holdout entries ended 0/0 then. Counting all 3 as passes would still give about −2.9 points, so the decision stands.

## What follows for TinySDD

1. Raise the default limits in worker profiles (32k output tokens, 20-minute timeout for slow reasoning models), and report when a run stopped on a limit.
2. Keep one revision round with the check output as the default.
3. Stop generic instruction tuning. Measure the preparation skills (spec, slice, context) instead, on real repository slices with operator acceptance rather than Exercism.
4. Let the preparing model pick a worker per slice, with visible escalation (#164).

Registry cards for the limit variants are in `profiles/titan-qwen36-35b-a3b-2x128k-mt32-v1.json`, `profiles/titan-gemma4-26b-a4b-2x64k-lim-v1.json` and `profiles/titan-muse-glimmer-2x64k-lim-v1.json`. The qwen36 and qwen36mt32 profiles share a route, so `tinysdd init` reports `PROFILE_MATCH_AMBIGUOUS` until one is removed from the registry.
