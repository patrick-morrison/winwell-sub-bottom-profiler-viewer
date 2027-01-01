// The steps from the files to the picture, in words, with the values in use. Steps can name a set of controls.
const size = v => v < 1 ? `${+(v * 100).toFixed(1)} cm` : `${+v.toFixed(2)} m`;
const count = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

/** What a step shares with the Four Barges report, and the page. Only what the report itself says. */
const cited = (title, s) => ({
  Read: s.kind === 'raw' && !s.high && ['low channel', 26],
  Position: s.kind === 'raw' && !s.corrected && !s.ahead && !s.right && ['recorded GPS positions', 26] || s.kind === 'raw' && !s.corrected && s.fits && s.ahead === s.fits[0] && s.right === s.fits[1] && ['transducer on the starboard hull, GPS receivers offset on the cabin roof (Figure 12)', 19],
  Filter: s.kind === 'raw' && s.way === 'report' && ['no stacking, envelope, Algo 1P, median filter, thresholds of 5 (Figure 13)', 26],
  Section: s.palette === 'report15' ? ['15-colour palette', 33] : s.palette === 'report' && ['ten-colour palette', 26],
  Volume: s.kind === 'raw' && ['3D from closely spaced lines', 24],
}[title] || null);

/** The filters in use, in the order they run. */
function chainOf(f) {
    const under = f.cut && `${+(f.cut * 100).toFixed(1)}% of full scale`, sharpen = [f.rise && 'average over three-sevenths of a cycle of the signal', under && `set anything under ${under} to zero`, f.rise && 'subtract the echo six-sevenths of a cycle above and drop anything below zero, to sharpen layers'];
  return [
    f.band && `keep ${f.band.join('–')} kHz`, f.ringing > 1 && `subtract the average of ${f.ringing} pings, to remove ringing`, 'take the signal strength (envelope)',
    f.spike && `replace spikes over ${f.spike}× both neighbouring pings`, f.median > 1 && `take the median of ${f.median} pings`, f.stack > 1 && `average ${f.stack} pings`, f.noise && `subtract ${f.noise}× each ping's 12.5th percentile, as noise`, f.water && `subtract ${f.water}× the average level of the water above the bed`, f.multiples && `take ${Math.round(f.multiples * 100)}% off echoes that repeat at twice the bed's range`, f.swell && `move each ping so the bed follows its own average over about ${f.swell} s, to take out swell`, f.gain && `add ${f.gain} dB for every metre below the bed`, ...sharpen, f.agc && `even out strength over ${f.agc} m of depth`].filter(Boolean);
}

/** s.kind is 'raw', 'ascii' or 'saved'. Returns [{ title, text, part, ref }], where part is the id of the step's controls. */
export function methods(s) {
  const steps = [], add = (title, text, part) => steps.push({ title, text: text.filter(Boolean).join(' '), part, ref: cited(title, s) }), i = s.info;
  if (s.kind === 'raw') {
    const f = s.filters, chain = chainOf(f);
    add('Read', [`${count(s.files, 'Innomar .raw file')}, ${count(s.pings, 'ping')}.`, `${s.high ? 'High' : 'Low'} channel, ${s.khz} kHz.`], 'p-channel');
    add('Position', s.corrected ? ['Corrected position for every ping, from the file.'] : ['GPS from the file, about one fix a second. Pings in between are placed by the recorder\'s clock.', `${s.rtk}% RTK fixed.`, s.lost && `${count(s.lost, 'ping')} had no GPS position, and ${s.lost === 1 ? 'is' : 'are'} placed in a straight line between those that did.`, (s.ahead || s.right) && `Then moved from the antenna to the transducer: ${[s.ahead && `${Math.abs(s.ahead)} m ${s.ahead > 0 ? 'ahead' : 'behind'}`, s.right && `${Math.abs(s.right)} m to ${s.right > 0 ? 'starboard' : 'port'}`].filter(Boolean).join(' and ')}.`, s.fits && (s.ahead === s.fits[0] && s.right === s.fits[1] ? 'This is close to the best fit, both to the multibeam and where lines cross. Six line crossings measured on the report\'s Figure 22 then agree to 0.2 m.' : `The riverbed on these lines fits the multibeam well with the transducer ${s.fits[0]} m ahead of the antenna and ${s.fits[1]} m to starboard.`)], !s.corrected && 'p-offset');
    add('Depth', ['Echo time × sound speed ÷ 2.', s.corrected ? `Adds the ${s.start} m where recording starts, then takes off each ping's height. That removes the boat's motion. Both are from the file.` : 'Measured from the transducer, with zero set as in ISE\'s exports.', s.matched && `Each line then moves by up to ${size(s.lowest)}, so that the bed agrees where lines cross. ${s.matched[0] >= 0 ? `The middle gap there goes from ${(s.matched[0] * 100).toFixed(1)} to ${(s.matched[1] * 100).toFixed(1)} cm.` : 'No lines cross here, so none moved.'}${s.loose && s.matched[0] >= 0 ? ` ${count(s.loose, 'line')} cross${s.loose === 1 ? 'es' : ''} too few others to be matched, and did not move.` : ''}${s.matched[2] > 1 ? ` These lines form ${s.matched[2]} groups that never cross, so one group can sit deeper than another.` : ''}`, !s.corrected && (!s.matched || !f.swell) && `No ${[!s.matched && 'tide', !f.swell && 'motion'].filter(Boolean).join(' or ')} correction.`], 'p-sound');
    add('Filter', [`In order: ${chain.join('; ')}.`, s.way === 'matthews' && 'The settings that came closest to the original ISE grid of the James Matthews. This viewer\'s grid correlates with it at 0.92.', f.rise && 'Sharpening imitates Algo 1P in ISE. It finds the top edges of layers, and repeats less well from line to line. Check what you see against Unprocessed.'], 'p-filter');
    add('Section', ['Pings averaged into at most 1,200 columns a line, or finer when zoomed in. Each pixel shows the strongest echo in it.', s.colour]);
    add('Volume', [i ? `${s.area}, ${size(s.from)} to ${size(s.to)} deep.` : '', `Pings averaged into boxes ${size(s.cell)} wide and ${size(s.dz)} deep. Each box is then averaged with those at the same depth within ${size(s.reach)}, nearest counting most. This fills gaps between lines.`, s.asked < s.cell && `Widened from ${size(s.asked)} to fit in memory.`], 'p-volume');
  } else {
    if (s.kind === 'ascii') {
      add('Read', [`${count(s.files, 'ASCII export')}: east, north, depth and strength.`, 'Any filters were applied before export. None are added here.']);
      add('Position', ['East and north from the file.', s.zone ? `Placed on the map in UTM zone ${s.zone}.` : 'Too small for UTM, so shown as a local grid.']);
      add('Depth', [`As in the file, read as ${i.unit === 0.1 ? 'decimetres' : 'metres'}.`, s.unit ? 'Chosen here.' : i.unsure ? `That is a guess from the 10 cm steps in the file. If it is in metres, the data is ${+(i.from * 10).toFixed(1)} to ${+(i.to * 10).toFixed(1)} m deep and Units needs changing.` : 'Judged from the spacing between depths.'], 'p-unit');
    } else add('Read', ['A saved volume.', s.note]);
    add('Volume', [`${s.area}, ${size(s.from)} to ${size(s.to)} deep.`, s.kind === 'ascii' ? `Strongest value in each box, ${size(s.cell)} wide and ${size(s.dz)} deep. Each is then averaged with those at the same depth within ${size(s.reach)}, nearest counting most.` : `Boxes ${size(s.cell)} wide and ${size(s.dz)} deep, with gaps filled up to ${size(s.reach)}.`, s.kind === 'ascii' && s.asked < s.cell && `Widened from ${size(s.asked)} to fit in memory.`], s.kind === 'ascii' && 'p-cell');
  }
  if (i || s.kind === 'raw') add('Bed', [`First echo to reach ${s.pick}% of the column's peak strength, or of the site's usual peak if that is lower. A pick over 30 cm from the middle value within about 1.5 m is replaced by it. The bed is then the middle value of each 5 × 5 columns.`, s.kind === 'raw' && 'It is picked before any filter but Swell, so changing the others does not move it.', s.agree != null && `Crossing lines agree to ${Math.round(s.agree)} cm (median).`], s.kind !== 'saved' && 'p-pick');
  if (s.kind !== 'raw' && s.sections) add('Section', [s.tracks ? 'Cut from the volume along the survey lines in the file.' : `Cut from the volume${s.step ? ` every ${size(s.step)}` : ''}.`, 'Values are blended from the four nearest columns.', s.colour]);
  if (i) add('3D', ['Strength on a log scale, from the 40th to the 99.95th percentile of all readings above zero. Anything weaker is never drawn.', `Showing from ${s.top < 0 ? `${size(-s.top)} above` : `${size(s.top)} below`} the bed to ${size(s.bottom)} below it, above ${s.level}% strength.`, `Colours run from ${s.tint[0]} to ${s.tint[1]} ${s.byDepth ? 'below the bed' : 'strength'}.`, s.speck && `Groups under ${s.speck} boxes are hidden.`]);
  if (i && s.photo) add('Satellite', ['Esri World Imagery, laid flat at 0 m depth and half as wide again as the site. Dark water is brightened.']);
  if (s.sea) add('Multibeam', [`Gridded at ${size(s.sea)}, with small gaps filled.`, s.seaWay && `Its numbers are positive, and read as ${s.seaWay.depths ? 'depths' : 'heights'}.`, s.lift != null && `In 3D, moved ${s.lift < 0 ? 'down' : 'up'} ${Math.abs(s.lift).toFixed(2)} m by the median difference from the bed.`, 'On sections, each line is matched on its own.']);
  return steps;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Words to go under a figure, with what someone would need to make it again. `of` is the figure: its kind, line, and how much taller than true it is drawn. */
export function caption(s, of) {
  const l = of.line, raw = s.kind === 'raw', i = s.info, high = v => Math.abs(v - 1) < 0.05 ? 'Same scale up and along.' : `Heights drawn ×${v < 10 ? +v.toFixed(1) : Math.round(v)}.`, place = q => `${q[0].toFixed(1)} E, ${q[1].toFixed(1)} N`;
  const day = l?.date && /^\d\d\.\d\d\.\d{4}$/.test(l.date) ? l.date.split('.').map(Number) : null, on = day ? `, ${day[0]} ${MONTHS[day[1] - 1]} ${day[2]}` : '', has = k => of.kind === k || (of.kind === 'both' && k !== 'site'), t = new Date(), met = s.matched?.[0] >= 0, alone = met && has('section') && !!l?.loose;
  const title = { section: `${of.site}, ${l?.run}${on}.`, map: `${of.site}, map.`, both: `${of.site}. (a) Map. (b) ${l?.run?.[0].toUpperCase()}${l?.run?.slice(1)}${on}.`, site: `${of.site}, 3D view${l ? ` with ${l.run}` : ''}.` }[of.kind];
  return [title,
    of.kind !== 'map' && (raw ? `Sub-bottom profiler, ${s.high ? 'high' : 'low'} channel, ${s.khz} kHz.` : s.kind === 'ascii' ? 'Gridded from ASCII exports.' : `From a saved volume. ${s.note}`),
    has('section') && l && `From ${place(l.from)} to ${place(l.to)}${s.zone ? `, UTM zone ${s.zone}` : ''}.`,
    of.kind !== 'map' && raw && `Depth is below the ${s.corrected ? 'height datum' : 'transducer'}, at ${s.sound} m/s throughout.`,
    of.kind !== 'map' && raw && !s.corrected && 'Sound is usually faster in sediment, so buried depths may be slightly greater.',
    of.kind !== 'map' && !raw && `Depth is as given in the ${s.kind === 'ascii' ? 'exports' : 'saved volume'}.${s.kind === 'ascii' && !s.unit && i?.unsure ? ` It was read as ${i.unit === 0.1 ? 'decimetres' : 'metres'}, which is a guess.` : ''}`,
    of.kind !== 'map' && raw && met && !alone && (has('section') && l && Math.abs(l.lower) >= 0.005 ? `The line was moved ${l.lower > 0 ? 'up' : 'down'} ${size(Math.abs(l.lower))} so the bed agrees where lines cross.` : 'Lines were moved up or down so the bed agrees where they cross.'),
    of.kind !== 'map' && raw && s.matched?.[2] > 1 && `The lines form ${s.matched[2]} groups that never cross, so one group can sit deeper than another.`,
    of.kind !== 'map' && raw && s.matched && (alone ? 'This line crosses too few others to be matched to them.' : !met && 'No lines cross, so none were matched in depth.'),
    of.kind !== 'map' && raw && (!met || alone) && !s.corrected && 'Not corrected for tide.',
    raw && (s.ahead || s.right) && `The transducer was ${[s.ahead && `${Math.abs(s.ahead)} m ${s.ahead > 0 ? 'ahead of' : 'behind'}`, s.right && `${Math.abs(s.right)} m to ${s.right > 0 ? 'starboard' : 'port'} of`].filter(Boolean).join(' and ')} the GPS antenna.`,
    of.kind !== 'map' && raw && `Filters: ${chainOf(s.filters).join('; ')}.`, of.kind !== 'map' && raw && s.filters.rise && 'Sharpening shows the top edge of a layer, so its thickness is not true.',
    i && (of.kind === 'site' || (!raw && has('section')) || (has('map') && of.slice)) && `Boxes ${size(s.cell)} wide and ${size(s.dz)} deep, with gaps filled up to ${size(s.reach)}.`,
    has('map') && of.slice && `The map shows the strength of echoes ${size(of.slice[0])} to ${size(of.slice[1])} below the bed.`,
    of.kind === 'map' && of.centre && s.zone && `Centred on ${place(of.centre)}, UTM zone ${s.zone}.`,
    has('section') && `${s.colour} ${high(of.tall || 1)}`,
    of.kind === 'site' && i && `Shown from ${s.top < 0 ? `${size(-s.top)} above` : `${size(s.top)} below`} the bed to ${size(s.bottom)} below it, above ${s.level}% strength.${s.speck ? ` Groups under ${s.speck} boxes are hidden.` : ''} ${high(of.stretch)}`,
    of.kind !== 'map' && of.bed && 'The multibeam was moved up or down to sit on the profiler\'s bed, so its height is not a check on it.',
    (has('map') || of.kind === 'site') && of.photo && 'Satellite: Esri World Imagery.',
    `Made with Winwell sub-bottom profiling viewer ${of.version}, ${t.getDate()} ${MONTHS[t.getMonth()]} ${t.getFullYear()}.`].filter(Boolean).join(' ');
}
