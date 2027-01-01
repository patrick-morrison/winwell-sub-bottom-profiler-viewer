---
name: sub-bottom-survey
description: Get a sub-bottom profiler survey (Innomar .raw, ISE ASCII exports, multibeam) into this viewer and work out the right settings for it. Covers reading, coordinates, antenna offset, tide, swell, filters, repeat echoes and the 3D grid, with a test for each. Use when someone brings their own survey, asks why lines or depths do not match, or asks which filters to use.
---

# Set up a sub-bottom survey

This project is independent of Innomar. It isn't made, endorsed or supported by them.

The aim is a workspace file that opens the survey with settings that have been tested, and a short account of what was tested. Measure first, change one thing at a time, and look at pictures as well as numbers.

## Before you start

- **Keep survey data out of git.** Put it in `data/`, which git ignores. A wreck's position can be sensitive, so do not commit, publish or upload data, coordinates or screenshots unless the owner says so.
- Build the command line tool with `cargo build --release` in `engine/`. It needs Rust. Ask before installing it. The tool is then `engine/target/release/sbp-raw`, and running it alone lists every option.
- The tools read `.raw` and the smaller `.sbpk` made by `sbp-raw pack`.
- Ask for what the files cannot tell you: the coordinate system, where the transducer sat relative to the GPS antenna, whether there is multibeam, whether the water was tidal, and what they hope to see. If they do not know, carry on and list what you assumed.
- Try the steps on `examples/applecross` first if you want to know what good output looks like. Its multibeam is `examples/applecross/multibeam.txt`.

## Work through these in order

Each step depends on the ones before it. Start with:

```
sbp-raw info  data/
sbp-raw check data/ --sea data/multibeam.txt
```

`check` measures steps 1 to 6 and 8. Leave `--sea` out if there is no multibeam.

**1. Reading.** Look at the file count, sample spacing, frequencies, sound speed and RTK share. The `.raw` reader was worked out from two surveys, so a new recorder may differ. If there is an ISE export of any line, run `sbp-raw ascii` on the same line and compare bed depth, position and length. Do not go on if they disagree.

**2. Coordinates.** They must be metres, in UTM or MGA. Confirm the site lands where the owner expects, on the satellite map. ASCII files do not hold a zone, so ask for it.

**3. Bed and depth zero.** The bed should be at a believable depth on every line. The outgoing pulse rings on for a metre or more and can be louder than the bed, so look at a section before trusting a pick. `check` names lines whose bed wanders. Fish, slopes and wrecks all do that. A wrong sound speed stretches depth.

**4. Antenna offset.** Positions are the antenna's until you say otherwise. `check` tries distances ahead and to starboard, and judges them by the multibeam and by crossings. Accept an answer only if both agree, the gain is clear, and it fits how the boat was rigged. If it says the range is too loose, it can even pick the wrong side of the boat. Confirm it with `score` (step 7) at a few offsets, which is often the sharpest test. GPS delay looks the same as a distance ahead, so say that it could be either.

**Then run `check` again with `--ahead` and `--right`.** The tide and swell figures are noisy until the offset is in.

**5. Tide.** `check` lists how much deeper each line lies than the rest. A smooth change through the day is the tide, or a river rising or falling. Matching is worth using if the crossings it left out agree better afterwards. If the shifts jump about at random, something else is wrong, so go back to step 4. In the tool this is `--level`.

**6. Swell.** Compare the crossing gaps, and the fit to the multibeam, at each time given. Use the shortest that helps, usually 1 to 2 seconds. Longer ones flatten real humps, and a wreck on the bed is a real hump. The figures are for the whole survey and hide a single bad line, so make a section of the line that `check` says moves most, with and without `--swell`. If only one line bobs, leave the filter off and switch that line off or note it. Leave it off too if the bed itself matters and there is no multibeam to check it.

**7. Filters.** Start with `--median 3`. Add one filter at a time and test it:

```
sbp-raw score data/ --ahead 0.5 --right -1 --level --median 3 --band 5-15
```

`score` splits the lines into two halves and asks whether both show the same echoes below the bed. Keep a filter if agreement rises by more than about 0.02 and the share of ground that still has an echo does not fall much. Two kinds of filter score well unfairly: those that delete most of the data, because blank matches blank, and averaging, which always looks better the more you do. Set the band around the low channel's frequency.

| Trying to fix | Filter |
| --- | --- |
| Hum and noise outside the signal | `--band` |
| Level bands at one depth on every ping | `--ringing` |
| Single bad pings | `--median`, `--despike` |
| Thick, blurred layers | `--rise` (like ISE's Algo 1P) |
| Haze that is also in the water | `--water`, `--cut` |
| Bed bobbing up and down | `--swell` |
| Deep layers too faint | `--gain`, then `--agc`. Both lift noise too |

**8. Repeat echoes.** The bed is heard again at about twice its range. `check` says where that starts and how strong it is. Treat any layer there that copies the shape of the bed as a repeat. `--multiples` weakens it and can weaken real layers with it. The surest fix is to stop the grid above that depth.

**9. The grid.** Keep depths from just above the bed to about 2 m below it. Start with voxels of 0.1 m and gap filling of 0.6 m, for lines about a metre apart. Use wider for lines further apart.

```
sbp-raw grid data/ -o data/grids/site --cell 0.1 --reach 0.6 --from <bed - 0.5> --to <bed + 2> --ahead 0.5 --right -1 --level --median 3
```

It prints how closely crossing lines agree on the bed (`bed_agreement_cm`). That tests positions and depths, and does not help choose a voxel size. The `.sbpv` opens in the viewer. The `.ply` is for Blender and can be hundreds of megabytes. Anything narrower than the line spacing was filled in, so do not read detail from it.

**10. Look.** `sbp-raw section <file> data/line.png --from 6 --to 9` with the same filters draws one line between those depths. It ignores the offset and `--level`. View several, including the worst ones from `check`. Look for buried echoes that hold together across neighbouring lines. The **Buried layer** slider on the viewer's map shows how strong the echo is at one depth below the bed, over the whole site. Then look at the same place in 3D.

## Hand it over

Write the settings to `data/workspace.json`. They drop this in with the survey files, all together. Every line's name, without its extension, goes in `lines`. The values here only show the format, so use your own. Anything left out opens as recorded, with no filters.

```json
{
  "workspace": 1,
  "site": "Site name",
  "depths": [6, 9],
  "current": "SITE_20260101_101500",
  "import": { "ahead": 0.5, "right": -1, "level": 1, "sound": 0, "low": 5, "high": 15 },
  "settings": { "f-band": true, "f-median": 3, "f-rise": true, "f-cut": 5, "b-cell": 0.1, "b-reach": 0.6 },
  "lines": { "SITE_20260101_101500": { "on": true } }
}
```

| Tool | Workspace |
| --- | --- |
| `--ahead`, `--right`, `--level` | `import`: `ahead`, `right`, `level` (1 is on). `sound` of 0 uses the file's own speed |
| `--band 5-15` | `f-band` true, with `low` and `high` in `import` |
| `--ringing`, `--despike`, `--rise` | `f-ring`, `f-spike`, `f-rise` (true or false) |
| `--median`, `--stack`, `--noise`, `--agc`, `--cut` | `f-median`, `f-stack`, `f-noise`, `f-agc`, `f-cut` |
| `--water`, `--multiples`, `--swell`, `--gain` | `f-water`, `f-multi`, `f-swell`, `f-gain` |
| `--from`, `--to` | `depths`. `current` is the line it opens on |
| `--cell`, `--reach` | `b-cell` (0.05, 0.1, 0.15, 0.2 or 0.5), `b-reach` (0.3, 0.6, 1 or 2) |

To try it yourself, run `python3 -m http.server --bind 127.0.0.1` in the repo and open the page. With browser tools you can fetch the files from `data/` in the page and set them on the `#files` input. Check that the lines, map and 3D all appear, and that **Processing** lists the settings you meant.

Then tell the owner, in a few lines: what was corrected and by how much, what you tried and left off, how deep the data can be trusted, and what is still a guess.

## Traps

- **A score can be won unfairly.** Swell filtering flattens the bed, so lines agree better whether or not it is right. Judge it on crossings and multibeam. Judge line matching on crossings that were left out of the fit, as `check` does.
- **Agreement with an ISE export** only tests the steps that were switched on in ISE. It says nothing about ones that were off.
- **Single-trace exports** we were given started a few samples down, so their depths looked shifted. Compare whole-line exports.
- **Multibeam and profiler beds** differ by a steady amount, as they use different zeros. Judge the spread around that, line by line.
- **Sharpening** keeps only the top of each layer. Good for finding edges, wrong for judging thickness or strength.
- **Several transducers side by side** on one pass see the same thing at the same time, so they do not confirm each other.
- **Naming what you see.** Say what the echo looks like and how sure you are. Echoes alone do not prove timber, metal or a hull.

## Changing the code

The engine is in `engine/src/`: `raw.rs` reads files, `filter.rs` the filters, `bed.rs` the bed and line matching, `volume.rs` the grid, `check.rs` the tests above. The page is plain JavaScript with no build step. After any change run `cargo test --release` in `engine/`, then `sh engine/build.sh`, and `node engine/example.mjs applecross` if it affects the example. A new filter also needs a control in `index.html`, its place in `filters()` in `app.js` and `wasm.rs`, and its words in `methods.js`.
