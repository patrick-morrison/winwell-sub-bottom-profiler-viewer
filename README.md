# Winwell sub-bottom profiling viewer

View Innomar sub-bottom profiler surveys in the browser, as sections, a map and 3D.

**[Open the viewer](https://patrick-morrison.github.io/winwell-sub-bottom-profiler-viewer/)** and drop in your files, or try the Applecross barge example. Your files stay on your computer.

![A buried barge in 3D, with one survey line and the multibeam riverbed](docs/3d.jpg)

![The survey lines on a map, with one line as a section](docs/lines.jpg)

## Files it opens

- **Innomar `.raw`**: sections, map and 3D.
- **Innomar ASCII** (`X Y Z strength`): the same, from a grid or from exported lines. Grids get sections cut along and across them, and you can draw your own on the map.
- **Multibeam** (`X Y Z` text, on the same grid as your lines): shown on the map, sections and 3D.
- **Workspace `.json`**: labels, measurements, figures and settings you saved earlier. Add it with the same survey files.

## Labels and measurements

Right-click a section, or use **Label**, to name something. Labels show on the map and in 3D too. Turn them on or off there with **Labels**, or click one to go to its line. Click a label on a section to change or remove it, or drag it aside. Right-click it, or hold a finger on it, and choose **Move point** to change what it points at.

**Measure** draws a temporary line with its length. Drag its ends to adjust it. Press **Keep** to save it, then click it to name or remove it, or drag it off what you measured.

Labels and kept measurements are listed under **Labels** at the bottom of the side panel, where you can export them as CSV or GeoJSON. Drop either file back in to add them again. The example opens with the labels from the project report.

## Figures

**Figure** makes a picture of the map, a section, both together or the 3D view. Set the size in centimetres, the resolution, the text and what is shown. Tick **1:1** above a section first to keep one scale along and down. In the preview, drag the map, section or 3D to move it, and scroll to zoom. Drag labels, measurements, the legend and the scale bar where you want them. **Choose labels** picks which ones show.

- **Save figure** keeps it under **Figures** at the bottom of the side panel, to open and change later. The list is kept in the workspace.
- **Export PNG** downloads the picture. Its settings go inside the file, so you can drop the PNG back in with the same survey files. They include the line name, labels and map position. Untick **Keep settings in the PNG** to leave them out.

## In a headset

Open the viewer in the headset's browser, go to 3D and press **View in AR**. Pinch, or hold a trigger, with one hand to move the site. Use both hands to turn and resize it. The controls are from [BelowJS](https://github.com/patrick-morrison/belowjs).

## Before you rely on it

- The `.raw` reader was worked out from two surveys with two systems. Check your results against Innomar's ISE software.
- Coordinates need to be in metres, in UTM or MGA. ASCII files don't give their zone, so set it on the map. It starts at 50 S (Perth).
- Depths are below the transducer, with no tide correction. Where the file has a corrected height for every ping, that is used too.
- Your files open unprocessed, with the weakest echoes hidden. **Processing** lists every step from the files to the picture, and changes any of them live, for the lines and the 3D. Two presets come as near as this viewer can to ISE's original *James Matthews* grid (correlation 0.92) and to the settings in the Four Barges report (Figure 13). Sharpening imitates ISE's Algo 1P: on eight lines not used to fit it, the result correlates with ISE at 0.95.
- Positions are the GPS antenna's. If the transducer was mounted away from it, set the distance under **Processing**, **Position**. The example uses 1.2 m ahead and 2.5 m to starboard, where its riverbed best matches the multibeam.
- 3D uses every ticked line. If that needs larger voxels than you asked for, it says so.
- Multibeam is shifted up or down to match the profiler's bed. The 3D settings show by how much.

## Credits

The example is from the [Winwell Foundation](https://winwellfoundation.org/)'s [Four Barges Project](https://patrick-morrison.github.io/winwell-opendata/), led by Dr Trevor Winton and funded by the Heritage Council of Western Australia (grant 40CHG2025). Multibeam by Justin Anning. Read the [project report](https://winwellfoundation.org/wp-content/uploads/2026/02/4-Barges-Project-Final-Report.pdf).

Viewer by Patrick Morrison. Not connected with Innomar.

## Development

Run `python3 -m http.server` in this folder. The engine is Rust, in `engine/`. After any change, run `sh engine/build.sh`.

The code is [MIT licensed](LICENSE). The example data is not covered by that licence, and the libraries in `vendor/` keep their own.
