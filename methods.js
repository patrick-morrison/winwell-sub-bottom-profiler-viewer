// The steps from the files to the picture, in words, with the values in use. Steps can carry fields to change.
const size = v => v < 1 ? `${+(v * 100).toFixed(1)} cm` : `${+v.toFixed(2)} m`;
const count = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;
const SOUND = { key: 'sound', label: 'Sound speed', unit: 'm/s', min: 1300, max: 1700, step: 1 };
const PICK = { key: 'pick', label: 'Threshold', unit: '%', min: 5, max: 95, step: 1 };
const VOXELS = [[0, 'As exported'], [0.1, '10 cm'], [0.2, '20 cm'], [0.5, '50 cm'], [1, '1 m']];

/** What a step shares with the Four Barges report, and the page. Only what the report itself says. */
const cited = (title, s) => ({
  Read: s.kind === 'raw' && !s.high && ['low channel', 26],
  Position: s.kind === 'raw' && !s.corrected && ['recorded GPS positions', 26],
  Filter: s.kind === 'raw' && [`${[s.filters.stack < 2 && 'no stacking', 'envelope', s.filters.post && 'post-filter', s.filters.median > 1 && 'median filter', s.filters.cut === 0.05 && 'thresholds of 5'].filter(Boolean).join(', ')} (Figure 13)${!s.filters.post && s.example ? '. No post-filter at Applecross (p. 33)' : ''}`, 26],
  Section: s.palette === 'report' && ['ten-colour scale', 26],
  Volume: s.kind === 'raw' && ['3D from closely spaced lines', 24],
}[title] || null);

/** s.kind is 'raw', 'ascii' or 'saved'. Returns [{ title, text, fields, ref }]. */
export function methods(s) {
  const steps = [], add = (title, text, ...fields) => steps.push({ title, text: text.filter(Boolean).join(' '), fields, ref: cited(title, s) }), i = s.info;
  if (s.kind === 'raw') {
    const f = s.filters, chain = [
      f.band && `keep ${f.band.join('–')} kHz`, f.ringing > 1 && `subtract the average of ${f.ringing} pings, to remove ringing`, 'take the signal strength (envelope)',
      f.spike && `replace spikes over ${f.spike}× both neighbouring pings`, f.median > 1 && `take the median of ${f.median} pings`, f.stack > 1 && `average ${f.stack} pings`, f.noise && `subtract ${f.noise}× each ping's 12.5th percentile, as noise`, f.cut && `drop anything under ${+(f.cut * 100).toFixed(1)}% of full scale`, f.rise && 'take how much the echo strengthens over the next five-sevenths of a cycle, and drop where it weakens, like Algo1P in ISE', f.post && !f.rise && 'average over one cycle of the signal, then subtract 0.8× the echo just above, to sharpen layers', f.agc && `even out strength over ${f.agc} m of depth`].filter(Boolean);
    add('Read', [`${count(s.files, 'Innomar .raw file')}, ${count(s.pings, 'ping')}.`, `${s.high ? 'High' : 'Low'} channel, ${s.khz} kHz.`]);
    add('Position', s.corrected ? ['Corrected position for every ping, from the file.'] : ['GPS from the file, about one fix a second. Pings in between are placed by the recorder\'s clock.', `${s.rtk}% RTK fixed.`]);
    add('Depth', ['Echo time × sound speed ÷ 2.', s.corrected ? `Adds the ${s.start} m where recording starts, then takes off each ping's height. That removes the boat's motion. Both are from the file.` : 'Measured from the transducer, with zero set as in ISE\'s exports. No tide or motion correction.'], { ...SOUND, placeholder: s.sound });
    add('Filter', [`In order: ${chain.join('; ')}.`, f.rise && 'Fitted to one ping exported from ISE, which it matches at 0.96.', f.post && !f.rise && 'The sharpening was fitted to ISE exports of five Swan River lines. On eight others, the result correlates with ISE at 0.93.'], ...(f.band ? [{ key: 'low', label: 'Keep', min: 1, max: 30, step: 0.5 }, { key: 'high', label: 'to', unit: 'kHz', min: 2, max: 35, step: 0.5 }] : []));
    add('Section', ['Pings averaged into at most 1,200 columns a line, or finer when zoomed in.', s.colour]);
    add('Volume', [i ? `${s.area}, ${size(s.from)} to ${size(s.to)} deep.` : '', `Pings averaged into voxels ${size(s.cell)} wide and ${size(s.dz)} deep. Each voxel is then averaged with those within ${size(s.reach)}, nearest counting most. This fills gaps between lines.`, s.asked < s.cell && `Widened from ${size(s.asked)} to fit in memory.`],
      { key: 'vox', label: 'Voxels', options: s.voxels }, { key: 'reach', label: 'Fill gaps', options: s.reaches });
  } else {
    if (s.kind === 'ascii') {
      add('Read', [`${count(s.files, 'ASCII export')}: east, north, depth and strength.`, 'Any filters were applied before export. None are added here.']);
      add('Position', ['East and north from the file.', s.zone ? `Placed on the map in UTM zone ${s.zone}.` : 'Too small for UTM, so shown as a local grid.']);
      add('Depth', [`As in the file, read as ${i.unit === 0.1 ? 'decimetres' : 'metres'}.`, s.unit ? 'Chosen here.' : 'Judged from the spacing between depths.'], { key: 'unit', label: 'Units', options: [[0, 'Judge from spacing'], [1, 'Metres'], [0.1, 'Decimetres']] });
    } else add('Read', ['A saved volume.', s.note]);
    add('Volume', [`${s.area}, ${size(s.from)} to ${size(s.to)} deep.`, s.kind === 'ascii' ? `Strongest value in each voxel, ${size(s.cell)} wide and ${size(s.dz)} deep. Each is then averaged with those within ${size(s.reach)}, nearest counting most.` : `Voxels ${size(s.cell)} wide and ${size(s.dz)} deep, with gaps filled up to ${size(s.reach)}.`], ...(s.kind === 'ascii' ? [{ key: 'cell', label: 'Voxels', options: VOXELS }] : []));
  }
  if (i || s.kind === 'raw') add('Bed', [`First echo to reach ${s.pick}% of the column's peak strength, or of the site's usual peak if that is lower. Picks over 30 cm from those around them are replaced, then smoothed over 5 × 5 voxels.`, s.agree != null && `Crossing lines agree to ${Math.round(s.agree)} cm (median).`], ...(s.kind === 'saved' ? [] : [PICK]));
  if (s.kind !== 'raw' && s.sections) add('Section', [s.tracks ? 'Cut from the volume along the survey lines in the file.' : `Cut from the volume${s.step ? ` every ${size(s.step)}` : ''}.`, 'Values are blended from the four nearest columns.', s.colour]);
  if (i) add('3D', ['Strength on a log scale, from the 40th to the 99.95th percentile.', `Showing ${size(s.top)} to ${size(s.bottom)} below the bed, above ${s.level}% strength.`, `Colours run from ${s.tint[0]} to ${s.tint[1]} ${s.byDepth ? 'below the bed' : 'strength'}.`, s.speck && `Groups under ${s.speck} voxels are hidden.`]);
  if (i && s.photo) add('Satellite', ['Esri World Imagery, laid flat at 0 m depth and half as wide again as the site. Dark water is brightened.']);
  if (s.sea) add('Multibeam', [`Gridded at ${size(s.sea)}, with small gaps filled.`, s.lift != null && `In 3D, moved ${s.lift < 0 ? 'down' : 'up'} ${Math.abs(s.lift).toFixed(2)} m by the median difference from the bed.`, 'On sections, each line is matched on its own.']);
  return steps;
}
