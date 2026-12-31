# What each step does, and where it came from

The steps are in the order they run. The names match **Processing** in the viewer. **ISE** is Innomar's own software, and **the report** is the [Four Barges report](https://winwellfoundation.org/wp-content/uploads/2026/02/4-Barges-Project-Final-Report.pdf).

In the equations, $x$ is the recorded signal, $E$ its strength, $i$ the ping and $z$ the depth. $\bar{E}$ is an average.

The **Four Barges** preset uses **Keep 5 to 15 kHz**, **Median pings**, **Zero under** and **Sharpen layers**. Every other filter is off until you turn it on.

## Placing the pings

**Depth.** Turns echo time into depth, using the speed of sound in water.

$$z = \frac{c\,t}{2}$$

*From:* the standard sonar equation. The zero is set to match depths in ISE's exports.

**Position.** Places pings between GPS fixes by the recorder's clock, then moves them from the antenna to the transducer, $a$ metres ahead and $r$ to starboard.

$$P = G + a\,\hat{f} + r\,\hat{s}$$

*From:* the report shows the two were apart on the boat. We found the distance at Applecross by trying many, and keeping the one where the bed best fits the multibeam.

**Line depths.** Moves each whole line up or down by $s$ so the bed agrees where lines cross, which takes out the tide. $d_{ij}$ is the gap between lines $i$ and $j$.

$$\min_s \sum \left\lvert d_{ij} - (s_i - s_j) \right\rvert$$

*From:* ISE can shift lines, and we worked out the shifts by least squares. At Applecross the gap at crossings kept out of the fit fell from 3.2 to 1.5 cm.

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

**Bed repeats.** Fades the second copy of the bed that shows at about twice its depth. It lines 201 pings up on that depth, averages them to get the copy $M$, and takes off a share $q$.

$$E' = \max(0,\ E - q\,M), \qquad z_{\mathrm{repeat}} \approx 2\,z_{\mathrm{bed}}$$

*From:* ISE has a step for these, known as multiples. A real layer at that depth can fade too.

**Swell.** Moves each ping so the bed $b$ follows its own average over a second or two, which takes out the boat's bobbing.

$$E'(z) = E(z + b - \bar{b})$$

*From:* the Four Barges files don't record the boat's motion, so we use the bed itself. It also flattens real humps, so it is off.

**Gain a metre.** Makes echoes $g$ decibels stronger for every metre $h$ below the bed, as sound fades on the way down.

$$E' = E \times 10^{\,g h / 20}$$

*From:* ISE has a step like it. It didn't bring out anything more in our tests.

**Zero under.** Sets anything weaker than a share of full scale to zero.

*From:* the report's threshold of 5.

**Sharpen layers.** Shows only where the echo gets stronger going down, which thins each layer to its top. $A$ is an average over 3/7 of a cycle of the signal, and $L$ is 6/7 of a cycle.

$$E'(z) = \max(0,\ A(z) - A(z - L))$$

*From:* the report's settings, where ISE calls it Algo 1P. Innomar's guide doesn't give the formula, so we fitted it to ISE exports of five lines. It correlates with ISE at 0.95 on eight others.

**Even out.** Divides each reading by the average around it, so faint and strong depths look alike.

$$E' \propto \frac{E}{\bar{E}_{\mathrm{near}} + 0.1\,\bar{E}_{\mathrm{ping}}}$$

*From:* standard automatic gain. The second term stops silence being blown up into signal.

## Building the 3D

**Volume.** Averages pings into small boxes, then fills gaps between lines from boxes at the same depth. Nearer ones, at distance $d$, count for more.

$$V = \frac{\sum w\,E}{\sum w}, \qquad w = e^{-d^2 / 2\sigma^2}$$

*From:* standard weighted averaging. $\sigma$ widens only where the nearest line is further off. Boxes and reach were chosen for each site. Anything narrower than the gap between lines is filled in.

**Bed.** Takes the first echo to reach a share of the usual peak, then replaces strays with the middle value around them.

*From:* our own rule. Using the *usual* peak stops a loud buried object being picked as the bed.

**Strength.** Colours follow the logarithm of strength, so faint layers show beside a loud bed.

*From:* standard for sonar, as the strongest echoes are thousands of times the weakest.
