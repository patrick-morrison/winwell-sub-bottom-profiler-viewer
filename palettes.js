// Each palette is a list of [r, g, b] stops from weak to strong.
const hex = s => s.match(/.{6}/g).map(c => [0, 2, 4].map(i => parseInt(c.slice(i, i + 2), 16)));
export const palettes = {
  // Innomar ISE's ten-colour palette, as used in the Four Barges report.
  report: hex('00a5ff0050ff0000ff0000a550ffa500ff5096ff00ffff00ffa000ff0000'),
  grey: [[245, 245, 245], [0, 0, 0]],
  greyOnBlack: [[20, 20, 20], [255, 255, 255]],
  magma: hex('0000041c10444f127b812581b5367ae55064fb8761fec287fcfdbf'),
  redblue: hex('2b4fa86fa3d8e6e6e6ea8a6cb2182b'),
  viridis: hex('44015448287 83e4a89 31688e 26828e 1f9e89 35b779 6ece58 b5de2b fde725'.replace(/ /g, '')),
  rainbow: hex('3a4cc02f8fe51fc8c84fd46da9dd3bf3c930f58b2ce2412c'),
};
export function colour(p, t) {
  if (p === palettes.report) return p[Math.min(9, Math.floor(t * 10))];
  const f = Math.max(0, Math.min(1, t)) * (p.length - 1), i = Math.min(p.length - 2, Math.floor(f)), k = f - i;
  return p[i].map((v, c) => v + (p[i + 1][c] - v) * k);
}
