# Changepoint validation

Does the detector find the quality shifts everybody agrees on? Ten well-known shows, each with one widely agreed turning point, chosen and written down from critical consensus (not from the detector's output). Where commentary points to a season rather than an episode, the expected shift is that season's first episode.

A show counts as **found** if the detector reports a shift in the same direction (rise/drop) within ±3 episodes (air order) of the expected one.

## Method recap

PELT (ruptures) on each episode's IMDb rating, weighted by log(1 + votes); weighted squared-error cost; minimum segment 5 episodes; the penalty is chosen by the modified BIC for changepoint models (mBIC) among 9 multiples of σ²·log n (σ² from a robust estimate of episode-to-episode noise).

## The ten shows and why

| Show | Expected shift | Why it is widely agreed |
|---|---|---|
| Game of Thrones | S08E01 drop | The rushed final season is the most widely criticised run in the show; its ratings collapsed. |
| The Office (US) | S08E01 drop | Steve Carell's Michael Scott left at the end of season 7; seasons 8 onward are widely seen as weaker. |
| Two and a Half Men | S09E01 drop | Charlie Sheen was fired and replaced by Ashton Kutcher from season 9. |
| Scrubs | S09E01 drop | Season 9 ('Med School') rebooted the show around new characters and is widely disliked. |
| House of Cards | S06E01 drop | Kevin Spacey was removed; the shortened final season is the show's worst received. |
| Westworld | S03E01 drop | Season 3 moved to the real world and is widely seen as a big step down. |
| Heroes | S02E01 drop | A celebrated first season was followed by a famous sophomore slump. |
| Parks and Recreation | S02E01 rise | A rough, short first season; the show found its voice from season 2. |
| The Walking Dead | S07E01 drop | The Negan era opened with a divisive premiere; reception and viewership declined from season 7. |
| True Detective | S02E01 drop | Season 1 is acclaimed; season 2 is the standard example of a disappointing follow-up. |

## Results

| Show | Episodes | Expected | Found? | Nearest detected shift | Off by | All detected shifts |
|---|---|---|---|---|---|---|
| Game of Thrones | 73 | S08E01 drop | ✅ | S08E01 (9.0 → 6.4, effect -4.1) | 0 | S08E01 drop |
| The Office (US) | 191 | S08E01 drop | ✅ | S08E03 (8.2 → 7.4, effect -1.7) | 2 | S08E03 drop, S09E19 rise |
| Two and a Half Men | 262 | S09E01 drop | ✅ | S09E01 (7.9 → 5.5, effect -8.0) | 0 | S09E01 drop, S09E08 rise, S12E01 drop |
| Scrubs | 182 | S09E01 drop | ✅ | S09E01 (8.1 → 6.2, effect -4.0) | 0 | S09E01 drop |
| House of Cards | 73 | S06E01 drop | ✅ | S06E01 (8.4 → 4.1, effect -9.2) | 0 | S06E01 drop |
| Westworld | 36 | S03E01 drop | ❌ | S02E01 (8.9 → 8.1, effect -1.4) | -10 | S02E01 drop |
| Heroes | 78 | S02E01 drop | ✅ | S02E01 (8.5 → 7.5, effect -4.2) | 0 | S01E16 rise, S02E01 drop, S03E16 drop |
| Parks and Recreation | 124 | S02E01 rise | ✅ | S02E01 (7.2 → 8.1, effect +2.1) | 0 | S02E01 rise |
| The Walking Dead | 177 | S07E01 drop | ✅ | S07E02 (8.4 → 7.2, effect -2.0) | 1 | S07E02 drop, S08E12 rise, S10E17 drop, S10E22 rise |
| True Detective | 30 | S02E01 drop | ✅ | S02E01 (9.2 → 8.0, effect -3.6) | 0 | S02E01 drop, S04E01 drop |

**9/10 found within ±3 episodes.**

## Misses

- **Westworld**: expected S03E01 drop, nearest detection S02E01 (8.9 → 8.1, effect -1.4) (-10 episodes away). The detector places the decline at the start of season 2 instead: season 2 was already rated clearly below season 1, and season 3 does not differ enough from season 2 for BIC to justify another segment. Arguably a fair reading of the ratings rather than a detector fault, but it does not match the agreed turning point, so it counts as a miss.
