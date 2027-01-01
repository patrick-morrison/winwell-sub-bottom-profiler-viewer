# What each step does, and where it came from

The steps are in the order they run. The names match **Processing** in the viewer. **ISE** is Innomar's own software, and **the report** is the [Four Barges report](https://winwellfoundation.org/wp-content/uploads/2026/02/4-Barges-Project-Final-Report.pdf).

In the equations, $x$ is the recorded signal, $E$ its strength, $i$ the ping and $z$ the depth. $\bar{E}$ is an average.

The **Sharpened** preset follows the Four Barges report with **Median pings**, **Remove under** and **Sharpen layers**, and adds **Keep 5 to 15 kHz**. Every other filter is off until you turn it on.

Use that preset to see the edges of layers. It matches the look of the report, and it costs some reliability. At Applecross we built the 3D from each half of the survey and compared the buried echoes. They agreed at 0.69 unprocessed, 0.70 with the band and median, and 0.44 with the whole preset, where 1 is perfect. `sbp-raw score` runs this test on any survey. This gives the first of those numbers, from the `engine` folder, and the filters go on the end:

```sh
./target/release/sbp-raw score ../examples/applecross --level --ahead 1.2 --right 2.5
```

Correct the depths and the antenna offset first, as here. Buried echoes can't agree if the lines themselves don't.

## Placing the pings

**Depth.** Turns echo time into depth, using the speed of sound in water.

$$z = \frac{c\,t}{2}$$

*From:* the standard sonar equation. The zero is the transducer, set to match depths in ISE's exports. One sound speed is used all the way down. Sound is usually faster in sediment, so a buried layer is really a little deeper below the bed than it reads. At 1,650 m/s in sediment and 1,500 in water, 1.0 m reads as 0.91 m.

**Position.** Places pings between GPS fixes by the recorder's clock, then moves them from the antenna to the transducer, $a$ metres ahead and $r$ to starboard.

$$P = G + a\,\hat{f} + r\,\hat{s}$$

A GPS receiver that misses an update repeats its last place, then jumps twice as far. That repeat is left out. After the last fix, the boat is taken to carry on as it was for up to two seconds. A stretch with no pings for half a metre or more is left blank on the line, in grey.

*From:* the report shows the two were apart on the boat. At Applecross we tried many distances. 1.2 m ahead and 2.5 m to starboard is close to the best fit, both to the multibeam and where lines cross. Distances within about half a metre fit nearly as well. A GPS position that arrives late looks just like a transducer further ahead: at Applecross's 1.3 m/s, 1.2 m is also 0.9 seconds. So find the offset again for a survey run at another speed.

**Line depths.** Moves each whole line up or down by $s$ so the bed agrees where lines cross, which takes out the tide. $d_{ij}$ is the gap between lines $i$ and $j$.

$$\min_s \sum \left\lvert d_{ij} - (s_i - s_j) \right\rvert$$

*From:* ISE can shift lines, and we worked out the shifts that fit the crossings best. Every crossing counts at first, so a tide of metres is found. Crossings still over 50 cm apart after that are left out, as one of the two lines has picked something other than the bed, and the shifts are worked out again. At Applecross we worked them out from half the pairs of lines. On the other half the middle gap fell from 3.2 to 1.7 cm. The height of the GPS antenna, which the fit never sees, rose and fell with the same shifts (correlation 0.86). Lines that cross too few others stay where they are. Groups of lines that never cross each other are matched one group at a time, and nothing ties one group's depths to another's. The viewer and `sbp-raw check` both say when that happens, and `check` prints the test above for any survey.

## Filters

**Keep … to … kHz.** Keeps only the frequencies the sounder sent out, which cuts hum and other noise.

*From:* a standard band-pass filter, set around the low channel's frequency.

**Remove ringing.** Takes off the average of the 401 pings around each one, which removes level stripes that repeat on every ping.

$$x'_i = x_i - \bar{x}_{401}$$

*From:* standard background removal, also used for ground radar. It can weaken a very flat real layer.

**Signal strength.** Turns the wiggles of the signal into how strong the echo is. This one is always on. $H$ is the Hilbert transform.

$$E = \sqrt{x^2 + H(x)^2}$$

*From:* the report's processing, which used the envelope too.

**Remove spikes.** Where one ping is over four times stronger than both its neighbours, uses the stronger neighbour.

*From:* our own simple rule for one-ping bursts of noise.

**Median pings.** Takes the middle value of a few neighbouring pings, which drops odd ones and keeps edges sharp.

$$E'_i = \mathrm{median}(E_{i-1}, E_i, E_{i+1})$$

*From:* the report's settings. The presets use 3.

**Average pings.** Averages neighbouring pings, which calms speckle and blurs things sideways.

*From:* ISE calls this stacking. The report left it off.

**Remove noise.** Takes $m$ times each ping's own quiet level off it. The quiet level is the value that an eighth of its readings fall below.

$$E' = \max(0,\ E - m\,E_{12.5\%})$$

*From:* our own, so that noisy pings are turned down more than clean ones.

**Water noise.** The same, with the level measured in the water above the bed, where there should be nothing.

$$E' = \max(0,\ E - m\,\bar{E}_{\mathrm{water}})$$

*From:* ISE has a step like it. It made little difference at Applecross.

**Bed repeats.** Fades the second copy of the bed that shows at about twice its depth. It lines 201 pings up on that depth, averages them to get the copy $M$, and takes off a share $q$ of what stands above its quiet level $M_{25\%}$. It works from 20 cm above that depth to 1.5 m below it.

$$E' = \max\left(0,\ E - q\,\max(0,\ M - M_{25\%})\right), \qquad z_{\mathrm{repeat}} \approx 2\,z_{\mathrm{bed}}$$

*From:* ISE has a step for these, known as multiples. A real layer at that depth can fade too.

**Swell.** Moves each ping so the bed $b$ follows its own average over a second or two, which takes out the boat's bobbing.

$$E'(z) = E(z + b - \bar{b})$$

*From:* the Four Barges files don't record the boat's motion, so we use the bed itself. It also flattens real humps, so it is off. A ping more than 30 cm from the average is left where it is, as boats don't bob that fast.

**Gain per metre.** Makes echoes $g$ decibels stronger for every metre $h$ below the bed, as sound fades on the way down.

$$E' = E \times 10^{\,g h / 20}$$

*From:* ISE has a step like it. It didn't bring out anything more in our tests.

**Remove under.** Sets anything weaker than a share of full scale to zero.

*From:* the report's threshold of 5.

**Sharpen layers.** Shows only where the echo gets stronger going down, which thins each layer to its top. $\lambda$ is the depth one cycle of the signal covers, about 7.5 cm at 10 kHz, and $A$ is an average over 3/7 of that, centred on the depth given. Where $A(z - \lambda/7)$ is under the **Remove under** level, the result is zero.

$$E'(z) = \max\left(0,\ A(z - \tfrac{\lambda}{7}) - A(z - \lambda)\right)$$

*From:* the report's settings, where ISE calls it Algo 1P. Innomar's guide doesn't give the formula, so we fitted it to ISE exports of five lines. It correlated with ISE at 0.95 on eight others. Those exports aren't ours to publish, so you can't repeat that test from this repository. A layer shows at its top edge, so its thickness can't be measured with this on.

**Even out.** Divides each reading by the average around it, so faint and strong depths look alike.

$$E' \propto \frac{E}{\bar{E}_{\mathrm{near}} + 0.1\,\bar{E}_{\mathrm{ping}}}$$

*From:* standard automatic gain. The second term stops silence being blown up into signal.

## Building the 3D

**Volume.** Averages pings into small boxes, then fills gaps between lines from boxes at the same depth. Nearer ones, at distance $d$, count for more, and so do boxes that more pings $n$ went into. A box counts only the pings that were recording at its depth.

$$V = \frac{\sum w\,E}{\sum w}, \qquad w = e^{-d^2 / 2\sigma^2}\,\min(\sqrt{n},\,4)$$

*From:* standard weighted averaging. $\sigma$ is 0.7 of the distance to the nearest ping, and at least 0.8 of a box. Boxes and reach were chosen for each site. Anything narrower than the gap between lines is filled in.

**Bed.** Takes the first echo in each ping to reach a share of the usual peak, past the outgoing pulse, then replaces strays with the middle value around them. It is picked before any filter except **Swell**, so changing the others can't move it. Between lines it is a straight ramp from one to the next.

*From:* our own rule. Using the *usual* peak stops a loud buried object being picked as the bed.

**Strength.** Colours follow the logarithm of strength, so faint layers show beside a loud bed. **Hide weak** is a place on that scale, the same on sections and in 3D. Under 25%, sections go on to show echoes weaker than the 3D keeps.

*From:* standard for sonar, as the strongest echoes are thousands of times the weakest.

## Every number we chose

These are fixed in the code unless marked as a setting. *Applecross* means we tried it on that survey. *Judgement* means nobody has tested other values.

| What | Value | Why | Tested on |
|---|---|---|---|
| Bed, share of the usual peak | 40%, a setting | Low enough to catch the start of the echo, above the noise in the water | Applecross, set beside the multibeam (see below) |
| Bed, a stray pick | 30 cm from its 61 neighbours | Larger than real steps between pings | Judgement |
| Fish above the bed | 60 cm clear, with 30 cm of quiet under them | Something standing on the bed has no quiet gap | Judgement |
| Crossings left out of line depths | Still 50 cm apart once the tide is out | One line has picked something else | Made-up tides of 2 m, Applecross |
| Squares where lines are compared | 25 cm | | Judgement |
| Remove ringing | 401 pings | Longer than most real flat layers | Judgement |
| Remove spikes | 4 times both neighbours | | Judgement |
| Remove noise | Level that an eighth of readings fall below | Quiet even where the line is busy | Judgement |
| Bed repeats | 201 pings | | Judgement |
| Sharpen layers | 3/7, 6/7 and 1/7 of a cycle | Best fit to ISE | 5 ISE exports, checked on 8 more |
| Box size | 10 cm by 2 cm, a setting | Chosen for each site by eye | Applecross |
| Gaps filled | 60 cm, a setting | Chosen for each site by eye | Applecross |
| Colours | From the 40th to the 99.95th percentile of strength | Leaves out the quiet water and a few extremes | Applecross |
| A hole in a line | 50 cm and 10 times the usual step | | Judgement |

## What a depth is worth

These are for Applecross, in 7 m of calm river with RTK positions. `sbp-raw check` gives the first for any survey. The next two compare the bed of the finished 3D with the multibeam.

- **Line to line:** where lines cross, the bed agrees to 1.7 cm in the middle and 4.7 cm at the 90th percentile.
- **Shape of the bed:** set beside the multibeam with one offset for the whole site, it differs by 2 cm in the middle and 6 cm at the 95th percentile.
- **Depth itself:** that one offset is 0.98 m. The two surveys were measured from different zeros, and we have nothing to check ours against. Use depths below the bed, or tie them to a known level.
- **Below the bed:** add the sound speed in sediment, which can make a layer up to a tenth deeper than it reads.

## Known limits

- The `.raw` layout was worked out from files of two systems. It isn't from Innomar.
- Nothing corrects for roll, pitch or the width of the beam. Edges of steep objects spread out.
- Echoes aren't migrated, so a small buried object shows as an arch.
- The zero of depth is four samples into the record for every system, as in ISE's exports of ours. Pulse length isn't considered.
- Gaps are filled at a level depth. On a 20% slope with lines 1 m apart, a filled layer can be 10 cm out halfway between them.
- The first second of a line can be up to a second's travel out of place, as the first GPS fix is older than the first ping.
- Echoes that hit the top of the scale were stronger than they read. `sbp-raw check` counts them.
- The bed is the only thing lines are matched on. A flat error shared by every line stays in.
