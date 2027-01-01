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
    add('Read', [`${count(s.files, '.raw file')}, ${count(s.pings, 'ping')} from an Innomar sub-bottom profiler.`, `${s.high ? 'High' : 'Low'} channel, ${s.khz} kHz.`, s.partial && `${count(s.partial, 'file')} ended partway through a ping, so may be cut short.`], 'p-channel');
    add('Position', s.corrected ? ['Corrected position for every ping, from the file.', s.bare && `${count(s.bare, 'ping')} had no height, so the boat\'s motion stays in ${s.bare === 1 ? 'it' : 'them'}.`] : ['GPS from the file, about one fix a second. Pings in between are placed by the recorder\'s clock.', `${s.rtk}% RTK fixed.`, !s.ahead && !s.right && 'These are the GPS antenna\'s positions. If the transducer was somewhere else on the boat, every label and measurement is out by that distance. Measure it on the boat and enter it here.', s.lost && `${count(s.lost, 'ping')} had no GPS position, and ${s.lost === 1 ? 'is' : 'are'} placed in a straight line between those that did.`, (s.ahead || s.right) && `Then moved from the antenna to the transducer: ${[s.ahead && `${Math.abs(s.ahead)} m ${s.ahead > 0 ? 'ahead' : 'behind'}`, s.right && `${Math.abs(s.right)} m to ${s.right > 0 ? 'starboard' : 'port'}`].filter(Boolean).join(' and ')}.`, s.fits && (s.ahead === s.fits[0] && s.right === s.fits[1] ? 'This is close to the best fit, both to the multibeam and where lines cross. Six line crossings measured on the report\'s Figure 22 then agree to 0.2 m.' : `The riverbed on these lines fits the multibeam well with the transducer ${s.fits[0]} m ahead of the antenna and ${s.fits[1]} m to starboard.`)], !s.corrected && 'p-offset');
    add('Depth', [`Echo time × sound speed ÷ 2, at ${s.sound} m/s${s.soundSet ? `, set here. The file has ${s.fileSound}` : ', from the file'}.`, s.corrected ? `Adds the ${s.start} m where recording starts, then takes off each ping's height. That removes the boat's motion if the heights were corrected, which we take them to be. Both are from the file, so check the bed against a known depth.` : 'Measured from the transducer, with zero set as in ISE\'s exports.', s.matched && `Each line then moves by up to ${size(s.lowest)}, so that the bed agrees where lines cross. ${s.matched[0] >= 0 ? `The middle gap there goes from ${(s.matched[0] * 100).toFixed(1)} to ${(s.matched[1] * 100).toFixed(1)} cm.` : 'No lines cross here, so none moved.'}${s.loose && s.matched[0] >= 0 ? ` ${count(s.loose, 'line')} cross${s.loose === 1 ? 'es' : ''} too few others to be matched, and did not move.` : ''}${s.matched[2] > 1 ? ` These lines form ${s.matched[2]} groups that never cross, so one group can sit deeper than another.` : ''}`, !s.corrected && (!s.matched || !f.swell) && `No ${[!s.matched && 'tide', !f.swell && 'motion'].filter(Boolean).join(' or ')} correction.`], 'p-sound');
    add('Filter', [`In order: ${chain.join('; ')}.`, s.way === 'matthews' && 'The settings that came closest to the original ISE grid of the James Matthews, with a correlation of 0.92. That is a best fit to one survey, and not a separate test.', f.band && !s.high && String(s.khz).split(', ').some(k => +k < f.band[0] + 1 || +k > f.band[1] - 1) && `The low channel is ${s.khz} kHz, which is outside the band kept or at its edge. That weakens it or takes it out, so change the band.`, s.blunt && 'Sharpening did nothing on some lines, as it needs 3 to 199 samples in each cycle of the signal.', f.rise && 'Sharpening is our own version of Algo 1P in ISE, fitted to its exports. It finds the top edges of layers, and repeats less well from line to line. One thick echo can become two bands, so only read them as two layers if Unprocessed shows two.'], 'p-filter');
    add('Section', ['Pings averaged into at most 1,200 columns a line, or finer when zoomed in. Each pixel shows the strongest echo in it.', s.colour]);
    add('Volume', [i ? `${s.area}, ${size(s.from)} to ${size(s.to)} deep.` : '', `Pings averaged into boxes ${size(s.cell)} wide and ${size(s.dz)} deep. Each box is then averaged with those at the same depth within ${size(s.reach)}, nearest counting most. This fills gaps between lines.`, s.asked < s.cell && `Widened from ${size(s.asked)} to fit in memory.`], 'p-volume');
  } else {
    if (s.kind === 'ascii') {
      add('Read', [`${count(s.files, 'ASCII export')}: east, north, depth and strength.`, s.unread && `${count(s.unread, 'row')} could not be read, and ${s.unread === 1 ? 'was' : 'were'} left out.`, 'Any filters were applied before export. None are added here.']);
      add('Position', ['East and north from the file.', s.zone ? `Placed on the map in UTM zone ${s.zone}.` : 'Too small for UTM, so shown as a local grid.']);
      add('Depth', [`As in the file, read as ${i.unit === 0.1 ? 'decimetres' : i.unit === 0.01 ? 'centimetres' : 'metres'}.`, s.unit ? 'Chosen here.' : i.unsure ? `That is a guess from the steps in the file. If it is in metres, the data is ${+(i.from / i.unit).toFixed(1)} to ${+(i.to / i.unit).toFixed(1)} m deep and Units needs changing.` : 'Judged from the spacing between depths.'], 'p-unit');
    } else add('Read', ['A saved volume.', s.note]);
    add('Volume', [`${s.area}, ${size(s.from)} to ${size(s.to)} deep.`, s.kind === 'ascii' ? `Strongest value in each box, ${size(s.cell)} wide and ${size(s.dz)} deep. Each is then averaged with those at the same depth within ${size(s.reach)}, nearest counting most.` : `Boxes ${size(s.cell)} wide and ${size(s.dz)} deep, with gaps filled up to ${size(s.reach)}.`, s.kind === 'ascii' && s.asked < s.cell && `Widened from ${size(s.asked)} to fit in memory.`], s.kind === 'ascii' && 'p-cell');
  }
  if (i || s.kind === 'raw') add('Bed', [`First echo to reach ${s.pick}% of the column's peak strength, or of the site's usual peak if that is lower. A pick over 30 cm from the middle value within about 1.5 m is replaced by it. The bed is then the middle value of each 5 × 5 columns.`, s.kind === 'raw' && 'It is picked before any filter but Swell, so changing the others does not move it.', s.shallow && `The bed was picked ${size(s.shallow)} below the transducer. That may be the outgoing pulse, so check it on a section.`, s.agree != null && `Crossing lines agree to ${Math.round(s.agree)} cm (median).`], s.kind !== 'saved' && 'p-pick');
  if (s.kind !== 'raw' && s.sections) add('Section', [s.tracks ? 'Cut from the volume along the survey lines in the file.' : `Cut from the volume${s.step ? ` every ${size(s.step)}` : ''}.`, 'Values are blended from the four nearest columns.', s.colour]);
  if (i) add('3D', ['Strength on a log scale, from the 40th to the 99.95th percentile of all readings above zero. Anything weaker is never drawn.', `Showing from ${s.top < 0 ? `${size(-s.top)} above` : `${size(s.top)} below`} the bed to ${size(s.bottom)} below it, above ${s.level}% strength.`, `Colours run from ${s.tint[0]} to ${s.tint[1]} ${s.byDepth ? 'below the bed' : 'strength'}.`, s.speck && `Groups under ${s.speck} boxes are hidden.`]);
  if (i && s.photo) add('Satellite', ['Esri World Imagery, laid flat at 0 m depth and half as wide again as the site. Dark water is brightened.']);
  if (s.sea) add('Multibeam', [`Gridded at ${size(s.sea)}, with small gaps filled.`, s.seaWay && `Its numbers are positive, and read as ${s.seaWay.depths ? 'depths' : 'heights'}.`, s.lift != null && `In 3D, moved ${s.lift < 0 ? 'down' : 'up'} ${Math.abs(s.lift).toFixed(2)} m by the median difference from the bed.`, 'On sections, each line is matched on its own.']);
  return steps;
}

const WAYS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'], way = d => WAYS[Math.round(((d % 360) + 360) % 360 / 45) % 8];
/** Where a 3D view is seen from, in words. */
const seen = ({ from, down }) => down > 0.94 ? `Seen from above, with ${way(from + 180)} at the top.` : `Seen from the ${way(from)}, with ${way(from + 90)} on the left.`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Words to go under a figure, with what someone would need to make it again. `of` is the figure: its kind, line, and how much taller than true it is drawn. */
export function caption(s, of) {
  const l = of.line, raw = s.kind === 'raw', i = s.info, high = v => Math.abs(v - 1) < 0.05 ? 'Same scale up and along.' : `Heights drawn ×${v < 10 ? +v.toFixed(1) : Math.round(v)}.`, place = q => `${q[0].toFixed(1)} E, ${q[1].toFixed(1)} N`;
  const day = l?.date && /^\d\d\.\d\d\.\d{4}$/.test(l.date) ? l.date.split('.').map(Number) : null, on = day ? `, ${day[0]} ${MONTHS[day[1] - 1]} ${day[2]}` : '', has = k => of.kind === k || (of.kind === 'both' && k !== 'site'), t = new Date(), zone = s.zone ? `, UTM zone ${s.zone}${s.zoneSet ? ' as chosen here' : ''}, datum not given in the files` : '', met = s.matched?.[0] >= 0, alone = met && has('section') && !!l?.loose;
  const title = { section: `${of.site}, ${l?.run}${on}.`, map: `${of.site}, map.`, both: `${of.site}. (a) Map. (b) ${l?.run?.[0].toUpperCase()}${l?.run?.slice(1)}${on}.`, site: `${of.site}, 3D view${l ? ` with ${l.run}` : ''}.` }[of.kind];
  const shows = has('map') && of.shows, date = v => { const [a, b, c] = v.split('.').map(Number); return `${a} ${MONTHS[b - 1]} ${c}`; }, days = raw && s.days?.length ? `, recorded ${s.days.length > 1 ? `${date(s.days[0])} to ${date(s.days.at(-1))}` : date(s.days[0])}` : '';
  return [title,
    shows && [shows.lines && `${shows.photo ? 'White' : 'Black'}: survey lines${days}.`, shows.now && l && `Orange: ${l.run}.`, shows.sea && 'Shaded: multibeam.', shows.spans && 'Lengths on the map are straight lines, with bearings from true north.'].filter(Boolean).join(' '),
    of.kind === 'site' && days && `R${days.slice(3)}.`,
    of.kind === 'site' && of.from && seen(of.from),
    of.kind !== 'map' && (raw ? `Sub-bottom profiler, ${s.high ? 'high' : 'low'} channel, ${s.khz} kHz.` : s.kind === 'ascii' ? 'Gridded from ASCII exports.' : `From a saved volume. ${s.note}`),
    has('section') && l && !of.plain && `From ${place(l.from)} to ${place(l.to)}${zone}.`,
    of.kind !== 'map' && raw && `Depth is below the ${s.corrected ? 'height datum' : 'transducer'}, at ${s.sound} m/s throughout.`,
    of.kind !== 'map' && raw && !s.corrected && 'Sound is usually faster in sediment, so buried depths may be slightly greater.',
    of.kind !== 'map' && !raw && `Depth is as given in the ${s.kind === 'ascii' ? 'exports' : 'saved volume'}.${s.kind === 'ascii' && !s.unit && i?.unsure ? ` It was read as ${i.unit === 0.1 ? 'decimetres' : i.unit === 0.01 ? 'centimetres' : 'metres'}, which is a guess.` : ''}`,
    of.kind !== 'map' && raw && met && !alone && (has('section') && l && Math.abs(l.lower) >= 0.005 ? `The line was moved ${l.lower > 0 ? 'up' : 'down'} ${size(Math.abs(l.lower))} so the bed agrees where lines cross.` : 'Lines were moved up or down so the bed agrees where they cross.'),
    of.kind !== 'map' && raw && s.matched?.[2] > 1 && `The lines form ${s.matched[2]} groups that never cross, so one group can sit deeper than another.`,
    of.kind !== 'map' && raw && s.matched && (alone ? 'This line crosses too few others to be matched to them.' : !met && 'No lines cross, so none were matched in depth.'),
    of.kind !== 'map' && raw && (!met || alone) && !s.corrected && 'Not corrected for tide.',
    raw && (s.ahead || s.right) && `The transducer was ${[s.ahead && `${Math.abs(s.ahead)} m ${s.ahead > 0 ? 'ahead of' : 'behind'}`, s.right && `${Math.abs(s.right)} m to ${s.right > 0 ? 'starboard' : 'port'} of`].filter(Boolean).join(' and ')} the GPS antenna.`,
    raw && !s.corrected && !s.ahead && !s.right && 'Positions are the GPS antenna\'s. No transducer offset was applied.',
    of.kind !== 'map' && raw && `Filters: ${chainOf(s.filters).join('; ')}.`, of.kind !== 'map' && raw && s.filters.rise && 'Sharpening shows the top edge of a layer, so its thickness is not true.',
    i && (of.kind === 'site' || (!raw && has('section')) || (has('map') && of.slice)) && `Boxes ${size(s.cell)} wide and ${size(s.dz)} deep, with gaps filled up to ${size(s.reach)}.`,
    has('map') && of.slice && `The map shows the strength of echoes ${size(of.slice[0])} to ${size(of.slice[1])} below the bed.`,
    of.kind === 'map' && !of.plain && of.centre && s.zone && `Centred on ${place(of.centre)}${zone}.`,
    has('section') && of.ruled && raw && `Lengths follow the ${s.corrected ? 'transducer' : 'GPS antenna'}'s track, which on a bend is not the straight line.`,
    has('section') && high(of.tall || 1),
    of.kind === 'site' && i && `Shown from ${s.top < 0 ? `${size(-s.top)} above` : `${size(s.top)} below`} the bed to ${size(s.bottom)} below it, above ${s.level}% strength.${s.speck ? ` Groups under ${s.speck} boxes are hidden.` : ''} ${s.byDepth ? `Colour shows depth below the bed, from ${s.tint[0]} to ${s.tint[1]}.` : `Colour shows strength, from ${s.tint[0]} to ${s.tint[1]}${s.bright ? ', and brighter is stronger' : ''}.`} ${high(of.stretch)}`,
    of.kind !== 'map' && of.bed && 'The multibeam was moved up or down to sit on the profiler\'s bed, so its height is not a check on it.',
    (has('map') || of.kind === 'site') && of.photo && 'Satellite: Esri World Imagery.',
    has('section') && s.colour,
    `Made with Winwell sub-bottom profiling viewer ${of.version}, ${t.getDate()} ${MONTHS[t.getMonth()]} ${t.getFullYear()}.`].filter(Boolean).join(' ');
}
