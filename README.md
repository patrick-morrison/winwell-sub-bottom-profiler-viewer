# Winwell sub-bottom profiling viewer

Opens Innomar `.raw` sub-bottom profiler files in the browser.

**[Open the viewer](https://patrick-morrison.github.io/winwell-sub-bottom-profiler-viewer/)**

Drop in a folder of files. They are read on your computer and nothing is uploaded.

| File | What you get |
| --- | --- |
| Innomar SES `.raw`, or packed `.sbpk` | A section for every line, a map and a 3D view |
| ASCII export, `X Y Z strength` (`.txt`) | A 3D view |
| Multibeam, `X Y Z` (`.txt`, `.xyz`, `.pts`) | The riverbed or seabed, laid over the map, sections and 3D |
| `.sbpv` | A 3D volume saved from this viewer |
| Workspace `.json` | Your labels, measurements, zooms and settings, put back on the same lines |

## Using it

**Lines**
- ↑ ↓ steps through the lines. You can also click one on the map.
- Zoom: press Zoom, then drag a box on a section. Scroll or pinch to move around. Double-click for the full line.
- Measure: drag on a section for distance and depth, or on the map for distance and bearing.
- Adjust: filters, colours and channel.
- Add multibeam: a text file with east, north and height in metres on each row, on the same grid as the lines.
- Save figure and Save map export PNGs. Save workspace keeps your labels, measurements and settings. Drop it back in later.

**3D**
- ↑ ↓ peels down through the site. ← → steps the current line through it.
- Show the volume, surfaces, bed, current line and multibeam in any mix.
- Multibeam can be a surface or soft points, in its own colours.
- In a VR or AR headset, pinch with one hand to move it and two hands to turn and scale.

## Good to know

- The `.raw` format was worked out from survey files, checked against ASCII exports from Innomar's ISE software. It has been tested on one survey with one system, so check your own results against ISE.
- Coordinates are taken as metres, in UTM or MGA. East longitude is assumed.
- Depths are below the transducer. They are not corrected for tide. Any heave correction applied before recording is left as it is.
- Multibeam is moved up or down as a whole to sit on the profiler's own bed. The 3D settings show by how much.
- Reflectors can be echoes. Check anything important in the sections before you interpret the 3D.

## Data and credits

The example is the Applecross barge from the **[Winwell Foundation](https://winwellfoundation.org/) [Four Barges Project](https://patrick-morrison.github.io/winwell-opendata/)**, led by Dr Trevor Winton and funded by the Heritage Council of Western Australia (Heritage Grant Agreement 40CHG2025). Read the [project report](https://winwellfoundation.org/wp-content/uploads/2026/02/4-Barges-Project-Final-Report.pdf).

It has all 42 survey lines as recorded, low-frequency channel only. They are packed without loss from 359 MB to 72 MB. `sbp-raw unpack` turns them back into `.raw` files, with the high-frequency channel blank. The multibeam is from Justin Anning.

Viewer by Patrick Morrison. Uses [three.js](https://threejs.org) and [MapLibre GL JS](https://maplibre.org). Satellite imagery by Esri, Maxar and Earthstar Geographics.

This is an independent project with no connection to Innomar.

## Building

The page is static, so any web server will do:

```bash
python3 -m http.server
```

The reader, filters and gridding are in Rust, in `engine/`. To rebuild after changing any file:

```bash
rustup target add wasm32-unknown-unknown
sh engine/build.sh
```

It also works from the command line:

```bash
cd engine
cargo run --release -- info path/to/files
cargo run --release -- pack path/to/files -o packed
```

## Licence

The code is under the [MIT licence](LICENSE). The example data in `examples/` are not covered by it and stay with their owners. The libraries in `vendor/` keep their own licences.
