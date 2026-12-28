# Winwell sub-bottom profiler viewer

Opens Innomar `.raw` sub-bottom profiler files in the browser.

**[Open the viewer](https://patrick-morrison.github.io/winwell-sub-bottom-profiler-viewer/)**

Drop in a folder of files. They are read on your computer and nothing is uploaded.

| File | What you get |
| --- | --- |
| Innomar SES `.raw` | A section for every line, a map and a 3D view |
| ASCII export, `X Y Z strength` (`.txt`) | A 3D view |
| Multibeam, `X Y Z` (`.txt`, `.xyz`, `.pts`) | The riverbed or seabed, laid over the map, sections and 3D |
| `.sbpv` | A 3D volume saved from this viewer |

## Using it

**Lines**
- ↑ ↓ steps through the lines. You can also click one on the map.
- Crop: drag a box on a section. Scroll or pinch to move around. Double-click for the full line.
- Measure: drag on a section for distance and depth, or on the map for distance and bearing.
- Adjust: filters, colours and channel.
- Save figure and Save map export PNGs.

**3D**
- ↑ ↓ peels down through the site. ← → steps the current line through it.
- Show the volume, surfaces, bed, current line and multibeam in any mix.
- In a VR or AR headset, pinch with one hand to move it and two hands to turn and scale.

## Good to know

- The `.raw` format was worked out from survey files, checked against ASCII exports from Innomar's ISE software. It has been tested on one survey with one system, so check your own results against ISE.
- Coordinates are taken as metres, in UTM or MGA. East longitude is assumed.
- Depths are below the transducer. They are not corrected for tide. Any heave correction applied before recording is left as it is.
- Multibeam is moved up or down as a whole to sit on the profiler's own bed. The 3D settings show by how much.
- Reflectors can be echoes. Check anything important in the sections before you interpret the 3D.

## Data and credits

The Applecross and Bull Creek examples are from the **[Winwell Foundation Four Barges Project](https://patrick-morrison.github.io/winwell-opendata/)**, led by Dr Trevor Winton and funded by the Heritage Council of Western Australia (Heritage Grant Agreement 40CHG2025). They are gridded from the project's open data. The full raw data are available on request from the Winwell Foundation.

The James Matthews example is the export used in [sbp-vr](https://github.com/patrick-morrison/sbp-vr).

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
cd engine && cargo run --release -- info path/to/files
```

## Licence

The code is under the [MIT licence](LICENSE). The example data in `examples/` are not covered by it and stay with their owners. The libraries in `vendor/` keep their own licences.
