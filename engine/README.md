# sbp-raw

Reads `.raw` files from Innomar sub-bottom profilers, filters them, and grids crossing lines into a 3D volume. It is plain Rust with no dependencies. The viewer runs it as WebAssembly, and it is a command line tool too.

This is an independent project. It isn't made, endorsed or supported by Innomar. We use their name, and ISE, the name of their software, only to say what files it opens and what we compared it with. We worked out the file layout from our own surveys, so it may not hold for every system.

## On the command line

```sh
cargo build --release
./target/release/sbp-raw check survey/ --sea multibeam.txt   # what this survey needs
./target/release/sbp-raw grid survey/ -o out --level         # out.sbpv for the viewer, out.ply for Blender
./target/release/sbp-raw score survey/ --level --median 3    # do the filters bring out more that is real?
```

`check` finds how far the transducer was from the GPS antenna. Give that to the other two with `--ahead` and `--right`. To try them without a survey, use `../examples/applecross`.

Run it with nothing after it to see every option.

## In Rust

```rust,no_run
use sbp_raw::{bed, filter::Filters, raw};

let bytes = std::fs::read("line.raw").unwrap();       // or a packed .sbpk
let file = raw::parse("line.raw", &bytes).unwrap();
let filters = Filters { median: 3, ..Default::default() };
let strength = filters.apply(&file, false);          // one row a ping, low channel
let places = raw::track(&file);                      // east, north and height of every ping
let (_, bed) = bed::pick(&file, &strength);          // the sample where the bed starts
println!("{:.2} m below the transducer", (bed[0] as f64 - file.zero) * file.dz());
println!("at {:.1} E, {:.1} N", places[0][0], places[0][1]);
```

| File | What it does |
|---|---|
| `raw.rs` | Reads a file, and works out where each ping was |
| `filter.rs` | The filters, in a fixed order |
| `bed.rs` | Finds the bed, and how far lines must move to agree |
| `volume.rs` | Builds the 3D, cuts it and draws surfaces round strong echoes |
| `check.rs` | `check` and `score`, which measure a survey |
| `pack.rs` | Packs `.raw` files smaller. The low channel comes back exactly. The high one is left out unless you give `--both`, so keep your originals |

[Every step, its equation and every number we chose](../docs/processing.md).

## What is in a `.sbpv`

All numbers are little-endian. It opens with `SBP2`, then a u32 length and that many bytes of JSON. The JSON gives the size of the grid (`nx`, `ny`, `nz`), box sizes and depths in metres, the corners in metres east and north, and a note of how it was made. Then come:

1. The bed, a u16 for each column from the south-west corner, going east and then north. It counts boxes down from the top, and 65535 means none was found.
2. A u32 count of the columns stored, then a u32 for each saying which it is.
3. `nz` bytes for each of those columns, from the top down. 0 is no data. 1 to 255 is strength on a log scale, between the two natural logs in `log`.

## Tests

`cargo test --release` runs in seconds, on made-up signals and one example line. `sh build.sh` rebuilds the WebAssembly.

## Where we'd like a second opinion

- How we read the headers in `raw.rs`, and whether our zero depth is right for other systems and pulse lengths.
- The heading in our files sits about 90° from the way the boat was going, so we don't use it. We take it that the two antennas were set across the boat.
- How closely **Sharpen layers** matches ISE's Algo 1P on your own lines.
- Files from other models. Ours came from an Innomar smart and an SES-2000 quattro.
