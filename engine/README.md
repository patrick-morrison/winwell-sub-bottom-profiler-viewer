# sbp-raw

Reads Innomar `.raw` sub-bottom profiler files, filters them, and grids crossing lines into a 3D volume. It is plain Rust with no dependencies. The viewer runs it as WebAssembly, and it is a command line tool too.

Not connected with Innomar. The file layout was worked out from surveys.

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
| `pack.rs` | Packs `.raw` files smaller with nothing lost |

[Every step, its equation and every number we chose](../docs/processing.md).

## Tests

`cargo test --release` runs in seconds, on made-up signals and one example line. `sh build.sh` rebuilds the WebAssembly.

## Where we'd like a second opinion

- How we read the headers in `raw.rs`, and whether our zero depth is right for other systems and pulse lengths.
- The heading in our files sits about 90° from the way the boat was going, so we don't use it. We take it that the two antennas were set across the boat.
- How closely **Sharpen layers** matches ISE's Algo 1P on your own lines.
- Files from other models. Ours came from two.
