// The steps from the files to the picture, in words, with the values in use. Steps can name a set of controls.
const size = v => v < 1 ? `${+(v * 100).toFixed(1)} cm` : `${+v.toFixed(2)} m`;
const count = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

/** What a step shares with the Four Barges report, and the page. Only what the report itself says. */
const cited = (title, s) => ({
  Read: s.kind === 'raw' && !s.high && ['low channel', 26],
  Position: s.kind === 'raw' && !s.corrected && ['recorded GPS positions', 26],
  Filter: s.kind === 'raw' && s.way === 'report' && [`no stacking, envelope${s.filters.post ? ', post-filter' : ''}, median filter, thresholds of 5 (Figure 13)${s.filters.post ? '' : '. No post-filter at Applecross (p. 33)'}`, 26],
  Section: s.palette === 'report' && ['ten-colour scale', 26],
  Volume: s.kind === 'raw' && ['3D from closely spaced lines', 24],
}[title] || null);

/** s.kind is 'raw', 'ascii' or 'saved'. Returns [{ title, text, part, ref }], where part is the id of the step's controls. */
export function methods(s) {
  const steps = [], add = (title, text, part) => steps.push({ title, text: text.filter(Boolean).join(' '), part, ref: cited(title, s) }), i = s.info;
  if (s.kind === 'raw') {
    const f = s.filters, under = f.cut && `${+(f.cut * 100).toFixed(1)}% of full scale`, sharpen = f.rise ? [`take how much stronger the next five-sevenths of a cycle is than the last, and drop where it weakens${under ? `, or where the next is under ${under}` : ''}`]
      : [f.post && 'average over one cycle of the signal', under && `set anything under ${under} to zero`, f.post && 'subtract 0.8× the echo just above, to sharpen layers'], chain = [
      f.band && `keep ${f.band.join('–')} kHz`, f.ringing > 1 && `subtract the average of ${f.ringing} pings, to remove ringing`, 'take the signal strength (envelope)',
      f.spike && `replace spikes over ${f.spike}× both neighbouring pings`, f.median > 1 && `take the median of ${f.median} pings`, f.stack > 1 && `average ${f.stack} pings`, f.noise && `subtract ${f.noise}× each ping's 12.5th percentile, as noise`, ...sharpen, f.agc && `even out strength over ${f.agc} m of depth`].filter(Boolean);
    add('Read', [`${count(s.files, 'Innomar .raw file')}, ${count(s.pings, 'ping')}.`, `${s.high ? 'High' : 'Low'} channel, ${s.khz} kHz.`], 'p-channel');
    add('Position', s.corrected ? ['Corrected position for every ping, from the file.'] : ['GPS from the file, about one fix a second. Pings in between are placed by the recorder\'s clock.', `${s.rtk}% RTK fixed.`]);
    add('Depth', ['Echo time × sound speed ÷ 2.', s.corrected ? `Adds the ${s.start} m where recording starts, then takes off each ping's height. That removes the boat's motion. Both are from the file.` : 'Measured from the transducer, with zero set as in ISE\'s exports. No tide or motion correction.'], 'p-sound');
    add('Filter', [`In order: ${chain.join('; ')}.`, f.rise && 'Layer tops imitates Algo1P in ISE. It was fitted to one ping exported from ISE, which it matches at 0.96.', s.way === 'matthews' && 'The settings that came closest to the original ISE grid of the James Matthews. This viewer\'s grid correlates with it at 0.92.', f.post && !f.rise && 'The sharpening was fitted to ISE exports of five Swan River lines. On eight others, the result correlates with ISE at 0.93.'], 'p-filter');
    add('Section', ['Pings averaged into at most 1,200 columns a line, or finer when zoomed in.', s.colour]);
    add('Volume', [i ? `${s.area}, ${size(s.from)} to ${size(s.to)} deep.` : '', `Pings averaged into voxels ${size(s.cell)} wide and ${size(s.dz)} deep. Each voxel is then averaged with those at the same depth within ${size(s.reach)}, nearest counting most. This fills gaps between lines.`, s.asked < s.cell && `Widened from ${size(s.asked)} to fit in memory.`], 'p-volume');
  } else {
    if (s.kind === 'ascii') {
      add('Read', [`${count(s.files, 'ASCII export')}: east, north, depth and strength.`, 'Any filters were applied before export. None are added here.']);
      add('Position', ['East and north from the file.', s.zone ? `Placed on the map in UTM zone ${s.zone}.` : 'Too small for UTM, so shown as a local grid.']);
      add('Depth', [`As in the file, read as ${i.unit === 0.1 ? 'decimetres' : 'metres'}.`, s.unit ? 'Chosen here.' : 'Judged from the spacing between depths.'], 'p-unit');
    } else add('Read', ['A saved volume.', s.note]);
    add('Volume', [`${s.area}, ${size(s.from)} to ${size(s.to)} deep.`, s.kind === 'ascii' ? `Strongest value in each voxel, ${size(s.cell)} wide and ${size(s.dz)} deep. Each is then averaged with those at the same depth within ${size(s.reach)}, nearest counting most.` : `Voxels ${size(s.cell)} wide and ${size(s.dz)} deep, with gaps filled up to ${size(s.reach)}.`, s.kind === 'ascii' && s.asked < s.cell && `Widened from ${size(s.asked)} to fit in memory.`], s.kind === 'ascii' && 'p-cell');
  }
  if (i || s.kind === 'raw') add('Bed', [`First echo to reach ${s.pick}% of the column's peak strength, or of the site's usual peak if that is lower. A pick over 30 cm from the middle value within about 1.5 m is replaced by it. The bed is then the middle value of each 5 × 5 columns.`, s.agree != null && `Crossing lines agree to ${Math.round(s.agree)} cm (median).`], s.kind !== 'saved' && 'p-pick');
  if (s.kind !== 'raw' && s.sections) add('Section', [s.tracks ? 'Cut from the volume along the survey lines in the file.' : `Cut from the volume${s.step ? ` every ${size(s.step)}` : ''}.`, 'Values are blended from the four nearest columns.', s.colour]);
  if (i) add('3D', ['Strength on a log scale, from the 40th to the 99.95th percentile of all readings above zero. Anything weaker is never drawn.', `Showing ${size(s.top)} to ${size(s.bottom)} below the bed, above ${s.level}% strength.`, `Colours run from ${s.tint[0]} to ${s.tint[1]} ${s.byDepth ? 'below the bed' : 'strength'}.`, s.speck && `Groups under ${s.speck} voxels are hidden.`]);
  if (i && s.photo) add('Satellite', ['Esri World Imagery, laid flat at 0 m depth and half as wide again as the site. Dark water is brightened.']);
  if (s.sea) add('Multibeam', [`Gridded at ${size(s.sea)}, with small gaps filled.`, s.lift != null && `In 3D, moved ${s.lift < 0 ? 'down' : 'up'} ${Math.abs(s.lift).toFixed(2)} m by the median difference from the bed.`, 'On sections, each line is matched on its own.']);
  return steps;
}
