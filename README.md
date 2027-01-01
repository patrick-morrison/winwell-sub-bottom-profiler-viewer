# Winwell sub-bottom profiling viewer

View surveys from Innomar sub-bottom profilers in the browser, as sections, a map and 3D. There is nothing to install, and your files stay on your computer. The page needs the internet to open. The [desktop version](desktop/README.md) doesn't, but you have to build it yourself for now. The satellite picture comes from Esri, which can see the area you are looking at.

This is an independent project. It isn't made, endorsed or supported by Innomar. We use their name, and ISE, the name of their software, only to say what files it opens and what we compared it with. INNOMAR is a registered trademark of Innomar Technologie GmbH.

If something goes wrong here, please [tell us](https://github.com/patrick-morrison/winwell-sub-bottom-profiler-viewer/issues), not Innomar.

**[Open the viewer](https://patrick-morrison.github.io/winwell-sub-bottom-profiler-viewer/)**

![A buried barge in 3D, with one survey line and the multibeam riverbed](docs/3d.jpg)

## Quick start

1. Open the viewer and press **Applecross barge**, or drop in your own files.
2. Pick a line from the list or the map. The arrow keys step through them.
3. Move **Hide weak** until the layers stand out.
4. Press **Zoom** and drag a box to look closer. **Full line** goes back.
5. Go to **3D**. Drag to turn, scroll to zoom, and press ↑ ↓ to peel down through the riverbed.
6. Under **Workspace**, press **Save** to keep your labels, measurements, figures and settings. **Load** brings them back, and lists the survey files to add.

![The survey lines on a map, with one line as a section](docs/lines.jpg)

## Files it opens

| File | What you get |
| --- | --- |
| Innomar `.raw` | Sections, map and 3D |
| Innomar ASCII `.txt` (`X Y Z strength`) | The same. Sections are cut from the grid, and **Draw section** cuts your own |
| Multibeam text (`X Y Z`, same grid as your lines) | The riverbed on the map, sections and 3D |
| `.sbpv` and `.sbpk`, made by the [engine](engine/README.md) | A finished 3D, and `.raw` files packed smaller |
| Workspace, labels or figures saved from here | Your work back, once you add the survey files it lists |

ASCII files don't give their UTM zone, so set **Zone** on the map. It starts at 50 S (Perth). `.ses` and `.ses3` files don't open here.

## Processing

**Processing** lists every step from the files to the picture. Change a setting and the lines and 3D update. Your own files open unprocessed, with the weakest echoes hidden.

**[What each step does, and where it came from](docs/processing.md)** has a sentence and an equation for each, and [how ours compares with ISE](docs/processing.md#how-this-compares-with-ise).

Start with a **Preset**. **Light clean-up** comes close to the original ISE grid of the James Matthews. **Sharpened** uses the Four Barges report's median, threshold and our version of Algo 1P, with a band filter added. It is for finding the edges of layers, so turn it off to measure how thick one is.

- **Line depths**, under **Depth**, moves each line so the bed agrees where lines cross. Use it to take out the tide. The example has it on.
- **More filters** has water noise, repeat echoes of the bed, swell and gain. They are off to begin with. Turn on one at a time and compare.

## Set up your own survey with an AI agent

The repo has a [skill](.claude/skills/sub-bottom-survey/SKILL.md) that tells an agent such as Claude Code what to test on a new survey: positions, antenna offset, tide, swell, filters and repeat echoes.

1. Clone this repo and put your files in a folder called `data`. Git ignores it.
2. Open the folder in your agent and ask it to set up your survey.
3. Drop your files into the viewer with the `workspace.json` it makes.

The agent needs [Rust](https://rustup.rs/) to run the tests.

## Labels and measurements

- **Add a label:** right-click a section, or press **Label** and click. It shows on the map and in 3D too.
- **Change it:** click it to rename or remove it, or drag it aside. Right-click it and choose **Move point** to change what it points at.
- **Hide them all:** choose **This line's labels** or **No labels** above the section, on the map or in 3D. Or press **L**. **No labels** hides measurements too. **All labels** also shows those from other lines that pass within 1 m, drawn dashed.
- **Hide one:** open **Labels** in the side panel and press its eye, or right-click it. The workspace keeps this. Hidden ones stay in the list and in exports.
- **Measure:** press **Measure** and drag. Press **Keep** to save it. Right-click it to give it a name.
- **Export:** open **Labels** at the bottom of the side panel, then choose CSV or GeoJSON. Labels and measurements on lines can be dropped back in. Measurements from the map and 3D can't, so keep a workspace as well. **Lines** exports where each line ran. Lengths on a section follow the GPS antenna's track. On a bend, use the straight-line length in the CSV.

## Figures

Press **Figure** to make a picture of the map, a section, both together or the 3D view. Set the size and resolution, then drag things where you want them. Under **Labels in this figure**, tick the ones to show. That changes only this figure.

![The figure window, with a map and section ready to export](docs/figure.jpg)

**Save figure** keeps it in the workspace. **Export PNG** downloads it, and **Copy caption** gives you the words to go under it, with every setting used. The PNG also holds its settings, line name, labels and map position, so you can drop it back in and keep editing. Labels you unticked are left out of it. Untick **Keep settings in the PNG** to leave them out. The caption stays in the file, without the position.

## On a phone

Pinch to zoom the map, section or 3D. Tap the line's name at the bottom for the lists. Hold a finger on a section to add a label.

<img src="docs/phone.jpg" width="480" alt="The lines and 3D views on a phone">

## In a headset

Open the viewer in the headset's browser, go to **3D** and press **View in AR**. Pinch, or hold a trigger, with one hand to move the site. Use both hands to turn and resize it. More labels appear as you lean in. The controls are from [BelowJS](https://github.com/patrick-morrison/belowjs).

AR should also open on Android phones that support it. One finger moves the site, and two turn and resize it. Safari on iPhone can't open AR.

## Check your results

- We worked out how to read `.raw` files from two surveys, without a description of the format or help from Innomar. One used an Innomar smart, and the other an SES-2000 quattro. Other models may differ. Check your results against Innomar's ISE software.
- Coordinates need to be in metres, in UTM or MGA. The files don't say which datum the GPS used, so this viewer can't either. Ask whoever ran the survey, and put it in your report. In Australia, mixing up GDA94 and GDA2020 moves everything about 1.8 m.
- Depths are below the transducer. Software that adds the transducer's draught, to measure from the water surface, will read deeper by that much. The tide stays in unless you match **Line depths**. Where the file has a corrected height for every ping, that is used too.
- Positions are the GPS antenna's. If the transducer was somewhere else on the boat, set the distance under **Processing**, **Position**.
- Multibeam is moved up or down to match the profiler's bed. The 3D settings show by how much.
- The presets are not ISE, and don't replace it. **Light clean-up** correlates at 0.92 with the original grid of the James Matthews, which we tuned it to match. **Sharpened** correlates at about 0.80 with the ISE grid of Applecross. Those grids aren't ours to publish.
- We have only tried short, single-frequency pulses. Chirp (LFM) files will open but look wrong, and nothing warns you.

## What to archive

- The original `.raw` files. Don't keep only `.sbpk` or `.sbpv`, as nothing else opens them.
- A copy in an open format. That can be SEG-Y or XTF from Innomar's converter, or text from [`sbp-raw ascii`](engine/README.md).
- Labels as CSV, lines as GeoJSON, and the workspace.
- A note of the datum, sound speed, antenna offset and who ran the survey.

## Credits

The example is from the [Winwell Foundation](https://winwellfoundation.org/)'s [Four Barges Project](https://patrick-morrison.github.io/winwell-opendata/), led by Dr Trevor Winton and funded by the Heritage Council of Western Australia (grant 40CHG2025). Multibeam by Justin Anning. Read the [project report](https://winwellfoundation.org/wp-content/uploads/2026/02/4-Barges-Project-Final-Report.pdf).

Viewer by Patrick Morrison. Innomar had no part in it.

## Development

Run `python3 -m http.server` in this folder. The engine is Rust, in `engine/`. After any change, run `sh engine/build.sh`, and `node engine/example.mjs applecross` if it affects the example. It is also a command line tool, `sbp-raw`, which can check, grid and convert many files at once.

The code is [MIT licensed](LICENSE). The example data is not covered by that licence, and the libraries in `vendor/` keep their own.
