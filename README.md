# Winwell sub-bottom profiling viewer

View Innomar sub-bottom profiler surveys in the browser, as sections, a map and 3D. There is nothing to install, and your files stay on your computer. The satellite picture comes from Esri, which can see the area you are looking at.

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

ASCII files don't give their UTM zone, so set **Zone** on the map. It starts at 50 S (Perth).

## Processing

**Processing** lists every step from the files to the picture. Change a setting and the lines and 3D update. Your own files open unprocessed, with the weakest echoes hidden.

**[What each step does, and where it came from](docs/processing.md)** has a sentence and an equation for each.

Start with a **Preset**. **Light clean-up** comes close to the original ISE grid of the James Matthews. **Sharpened** follows the Four Barges report. It is for finding the edges of layers, so turn it off to measure how thick one is.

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
- **Measure:** press **Measure** and drag. Press **Keep** to save it.
- **Export:** open **Labels** at the bottom of the side panel, then choose CSV or GeoJSON. Either file can be dropped back in.

## Figures

Press **Figure** to make a picture of the map, a section, both together or the 3D view. Set the size and resolution, then drag things where you want them.

![The figure window, with a map and section ready to export](docs/figure.jpg)

**Save figure** keeps it in the workspace. **Export PNG** downloads it, and **Copy caption** gives you the words to go under it, with every setting used. The PNG also holds its settings, line name, labels and map position, so you can drop it back in and keep editing. Untick **Keep settings in the PNG** to leave them out.

## On a phone

Pinch to zoom the map, section or 3D. Tap the line's name at the bottom for the lists. Hold a finger on a section to add a label.

<img src="docs/phone.jpg" width="480" alt="The lines and 3D views on a phone">

## In a headset

Open the viewer in the headset's browser, go to **3D** and press **View in AR**. Pinch, or hold a trigger, with one hand to move the site. Use both hands to turn and resize it. More labels appear as you lean in. The controls are from [BelowJS](https://github.com/patrick-morrison/belowjs).

AR should also open on Android phones that support it. One finger moves the site, and two turn and resize it. Safari on iPhone can't open AR.

## Check your results

- The `.raw` reader was worked out from two surveys. Check your results against Innomar's ISE software.
- Coordinates need to be in metres, in UTM or MGA.
- Depths are below the transducer. The tide stays in unless you match **Line depths**. Where the file has a corrected height for every ping, that is used too.
- Positions are the GPS antenna's. If the transducer was somewhere else on the boat, set the distance under **Processing**, **Position**.
- Multibeam is moved up or down to match the profiler's bed. The 3D settings show by how much.
- The presets come close to ISE but don't match it exactly. The James Matthews grid correlates with the original at 0.92.

## Credits

The example is from the [Winwell Foundation](https://winwellfoundation.org/)'s [Four Barges Project](https://patrick-morrison.github.io/winwell-opendata/), led by Dr Trevor Winton and funded by the Heritage Council of Western Australia (grant 40CHG2025). Multibeam by Justin Anning. Read the [project report](https://winwellfoundation.org/wp-content/uploads/2026/02/4-Barges-Project-Final-Report.pdf).

Viewer by Patrick Morrison. Not connected with Innomar.

## Development

Run `python3 -m http.server` in this folder. The engine is Rust, in `engine/`. After any change, run `sh engine/build.sh`, and `node engine/example.mjs applecross` if it affects the example. It is also a command line tool, `sbp-raw`, which can check, grid and convert many files at once.

The code is [MIT licensed](LICENSE). The example data is not covered by that licence, and the libraries in `vendor/` keep their own.
