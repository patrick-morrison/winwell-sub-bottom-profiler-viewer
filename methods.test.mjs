import test from 'node:test';
import assert from 'node:assert/strict';
import { methods, caption } from './methods.js';
import { finish, recipeIn } from './png.js';
import { measured } from './figure.js';

const facts = (q = {}) => ({ kind: 'raw', info: null, high: 0, khz: '10', files: 42, pings: 60000, ahead: 1.2, right: 2.5, corrected: false, start: '0', sound: '1522', rtk: 100, matched: [0.0325, 0.0138], lowest: 0.06, way: 'none', colour: 'Full colour is strong.', zone: '50 S', tint: ['0%', '100%'], top: -1, bottom: 2, level: 11, cell: 0.1, dz: 0.02, asked: 0.1, reach: 0.6, pick: 40,
  filters: { band: null, ringing: 0, spike: 0, stack: 1, noise: 0, agc: 0, median: 1, rise: false, cut: 0, gain: 0, water: 0, swell: 0, multiples: 0 }, ...q });
const line = { run: 'run 09:37:38', date: '01.06.2025', lower: 0.061, from: [391104.21, 6459630.12], to: [391132, 6459649] };

test('a caption says what someone needs to make the figure again', () => {
  const t = caption(facts(), { kind: 'section', tall: 7.96, site: 'A barge', line, bed: true, version: 'abc123' });
  for (const k of ['A barge, run 09:37:38, 1 June 2025.', 'low channel, 10 kHz', 'From 391104.2 E, 6459630.1 N to 391132.0 E, 6459649.0 N, UTM zone 50 S, datum not given in the files.', 'below the transducer, at 1522 m/s', 'moved up 6.1 cm', '1.2 m ahead of and 2.5 m to starboard of the GPS antenna', 'Filters: take the signal strength (envelope).', 'Heights drawn ×8.', 'buried depths may be slightly greater', 'its height is not a check', 'viewer abc123']) assert.ok(t.includes(k), `${k} | ${t}`);
  assert.ok(!/undefined|NaN|null|\. \./.test(t), t); assert.ok(!t.includes('tide'));
});
test('it warns where a reader could be misled', () => {
  const rise = { ...facts().filters, rise: true, cut: 0.05, median: 3, band: [5, 15] };
  assert.match(caption(facts({ filters: rise }), { kind: 'both', tall: 1, site: 'A', line, version: 'v' }), /thickness is not true.*Same scale up and along/);
  assert.match(caption(facts({ matched: null }), { kind: 'section', tall: 2, site: 'A', line, version: 'v' }), /Not corrected for tide/);
  assert.match(caption(facts({ info: {}, speck: 32 }), { kind: 'site', site: 'A', line: null, photo: true, stretch: 3, version: 'v' }), /^A, 3D view\..*Boxes 10 cm wide and 2 cm deep.*1 m above the bed to 2 m below it.*Groups under 32 boxes.*×3.*Esri/);
  assert.doesNotMatch(caption(facts(), { kind: 'map', site: 'A', line, photo: true, version: 'v' }), /Filters|Depth|Heights/);
});
test('it claims a tide match only where there was one', () => {
  const of = l => ({ kind: 'section', tall: 2, site: 'A', line: l, version: 'v' });
  for (const t of [caption(facts({ matched: [NaN, NaN] }), of({ ...line, lower: 0 })), caption(facts(), of({ ...line, lower: 0, loose: true }))]) { assert.match(t, /Not corrected for tide/); assert.doesNotMatch(t, /so the bed agrees/); }
  assert.doesNotMatch(caption(facts(), of({ ...line, lower: 0 })), /tide/); // the middle line of a matched set does not move
});
test('grids and saved volumes say what their depths and boxes are', () => {
  const of = { kind: 'section', tall: 2, site: 'A', line, version: 'v' }, t = caption(facts({ kind: 'ascii', unit: 0, info: { unit: 0.1, unsure: true } }), of);
  for (const k of ['as given in the exports', 'decimetres, which is a guess', 'gaps filled up to 60 cm']) assert.ok(t.includes(k), `${k} | ${t}`); assert.doesNotMatch(t, /transducer|m\/s/);
  assert.match(caption(facts({ kind: 'saved', note: 'Low channel, 1522 m/s.', info: {} }), of), /saved volume\. Low channel, 1522 m\/s\..*as given in the saved volume.*gaps filled/);
});
test('a map says what it shows', () => {
  const t = caption(facts({ info: {} }), { kind: 'map', site: 'A', line, slice: [0.3, 0.4], centre: [391110, 6459636], photo: false, version: 'v' });
  for (const k of ['30 cm to 40 cm below the bed', 'Centred on 391110.0 E, 6459636.0 N, UTM zone 50 S']) assert.ok(t.includes(k), `${k} | ${t}`); assert.doesNotMatch(t, /Esri/);
});
test('the steps name every filter in the order they run', () => {
  const t = methods(facts({ filters: { ...facts().filters, band: [5, 15], median: 3, cut: 0.05, rise: true } })).find(s => s.title === 'Filter').text;
  const at = ['keep 5–15 kHz', 'envelope', 'median of 3', 'three-sevenths', 'under 5%', 'six-sevenths'].map(k => t.indexOf(k)); assert.ok(at.every((v, i) => v >= 0 && (!i || v > at[i - 1])), `${at} ${t}`);
});
test('pings with no GPS position are owned up to', () => {
  const of = lost => methods(facts({ lost })).find(s => s.title === 'Position').text; assert.match(of(119), /119 pings had no GPS position, and are placed in a straight line/); assert.doesNotMatch(of(0), /no GPS/);
});
test('it warns when the bed may be the pulse, and when the band misses the signal', () => {
  const text = (q, title) => methods(facts(q)).find(s => s.title === title).text, band = { ...facts().filters, band: [5, 15] };
  assert.match(text({ shallow: 0.4 }, 'Bed'), /picked 40 cm below the transducer\. That may be the outgoing pulse/); assert.doesNotMatch(text({ shallow: 0 }, 'Bed'), /outgoing pulse/);
  assert.match(text({ khz: '4', filters: band }, 'Filter'), /4 kHz, which is outside the band kept or at its edge/); assert.doesNotMatch(text({ filters: band }, 'Filter'), /outside the band/);
});
test('a picture can leave its place out of its caption', () => {
  for (const kind of ['section', 'map', 'both']) assert.doesNotMatch(caption(facts({ info: {} }), { kind, tall: 2, site: 'A', line, plain: true, centre: [391110, 6459636], version: 'v' }), /\d E,|UTM/);
  assert.match(caption(facts({ zoneSet: true }), { kind: 'section', tall: 2, site: 'A', line, version: 'v' }), /UTM zone 50 S as chosen here, datum not given/);
});
test('a PNG carries its caption, version and settings', async () => {
  const png = new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, ...Array(17).fill(0), 0, 0, 0, 0, 73, 69, 78, 68, 0, 0, 0, 0])]);
  const out = await finish(png, 300, JSON.stringify({ site: 'Café' }), 'A line, 1 June.', 'Viewer 1'), t = await out.text();
  assert.ok(t.includes('Description\0\0\0\0\0A line, 1 June.') && t.includes('Software\0\0\0\0\0Viewer 1')); assert.deepEqual(await recipeIn(out), { site: 'Café' });
  const bare = await finish(png, 300, false, 'A line.', 'Viewer 1'); assert.equal(await recipeIn(bare), null); assert.ok((await bare.text()).includes('Description'));
});
test('it says whose positions these are until the transducer is placed', () => {
  const at = q => methods(facts(q)).find(s => s.title === 'Position').text, of = { kind: 'section', tall: 2, site: 'A', line, version: 'v' };
  assert.match(at({ ahead: 0, right: 0 }), /antenna's positions.*enter it here/); assert.doesNotMatch(at({}), /enter it here/);
  assert.match(caption(facts({ ahead: 0, right: 0 }), of), /Positions are the GPS antenna's/); assert.match(caption(facts(), { ...of, ruled: true }), /Lengths follow the GPS antenna's track/); assert.doesNotMatch(caption(facts(), of), /Positions are/);
  assert.doesNotMatch(caption(facts({ ahead: 0, right: 0, corrected: true }), of), /Positions are/);
});
test('it says where the sound speed came from', () => {
  const depth = q => methods(facts(q)).find(s => s.title === 'Depth').text;
  assert.match(depth({ fileSound: '1522' }), /at 1522 m\/s, from the file\./); assert.match(depth({ sound: '1600', soundSet: true, fileSound: '1522' }), /at 1600 m\/s, set here\. The file has 1522\./);
});
test('a map and a 3D view have a key and a direction', () => {
  const shows = { lines: true, now: true, sea: true, photo: true }, days = ['01.06.2025', '03.06.2025'];
  assert.match(caption(facts({ days }), { kind: 'map', site: 'A', line, shows, version: 'v' }), /^A, map\. White: survey lines, recorded 1 June 2025 to 3 June 2025\. Orange: run 09:37:38\. Shaded: multibeam\./);
  const view = (from, down = 0) => caption(facts({ info: {}, days: ['01.06.2025'], bright: true }), { kind: 'site', site: 'A', line: null, stretch: 8, from: { from, down }, version: 'v' });
  assert.match(view(180), /^A, 3D view\. Recorded 1 June 2025\. Seen from the south, with west on the left\..*strength, from 0% to 100%, and brighter is stronger\./);
  assert.match(view(270), /from the west, with north on the left/); assert.match(view(180, 1), /from above, with north at the top/);
});
test('it says where a file was cut short, lacks heights or has rows it could not read', () => {
  const text = (q, title) => methods(facts(q)).find(s => s.title === title).text, band = { ...facts().filters, band: [5, 15], rise: true };
  assert.match(text({ partial: 1 }, 'Read'), /1 file ended partway/); assert.doesNotMatch(text({}, 'Read'), /partway/);
  assert.match(text({ corrected: true, bare: 3 }, 'Position'), /3 pings had no height, so the boat's motion stays in them/);
  assert.match(text({ khz: '15', filters: band }, 'Filter'), /at its edge/); assert.match(text({ filters: band, blunt: true }, 'Filter'), /Sharpening did nothing/);
  assert.match(methods({ ...facts({ kind: 'ascii', unread: 12 }), info: { unit: 1, from: 0, to: 9 }, area: '9 × 9 m', from: 0, to: 9 }).find(s => s.title === 'Read').text, /12 rows could not be read, and were left out/);
});
test('a length says how far apart its ends are where the track bends', () => {
  const q = { a: { m: 0, d: 7 }, b: { m: 12.3, d: 7 } };
  assert.equal(measured(q, 11.9), '12.30 m along the track (11.90 m straight)'); assert.equal(measured(q, 12.29), '12.30 m along'); assert.equal(measured(q), '12.30 m along');
});
