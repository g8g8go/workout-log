// Built-in exercise names and the ways people say them.
// kind: 'load' (barbell/dumbbell/machine), 'bw' (bodyweight, added load = bw+),
//       'timed' (holds), 'cardio' (distance / duration)

export const CATALOG = [
  ['Bench press', 'load', ['bench', 'bench press', 'flat bench', 'barbell bench', 'bb bench']],
  ['Incline bench press', 'load', ['incline bench', 'incline press', 'incline bench press', 'incline']],
  ['Dumbbell bench press', 'load', ['db bench', 'dumbbell bench', 'dumbbell press', 'db press']],
  ['Squat', 'load', ['squat', 'back squat', 'barbell squat']],
  ['Front squat', 'load', ['front squat']],
  ['Goblet squat', 'load', ['goblet squat']],
  ['Deadlift', 'load', ['deadlift', 'dl', 'conventional deadlift', 'deads']],
  ['Sumo deadlift', 'load', ['sumo', 'sumo deadlift']],
  ['Romanian deadlift', 'load', ['rdl', 'romanian deadlift', 'stiff leg deadlift', 'sldl']],
  ['Overhead press', 'load', ['ohp', 'overhead press', 'military press', 'shoulder press', 'strict press']],
  ['Barbell row', 'load', ['row', 'barbell row', 'bent over row', 'bent-over row', 'bb row', 'pendlay row']],
  ['Dumbbell row', 'load', ['db row', 'dumbbell row', 'one arm row', 'single arm row']],
  ['Lat pulldown', 'load', ['lat pulldown', 'pulldown', 'lat pull down', 'pull down']],
  ['Seated cable row', 'load', ['cable row', 'seated row', 'seated cable row']],
  ['Biceps curl', 'load', ['curl', 'bicep curl', 'biceps curl', 'barbell curl', 'dumbbell curl', 'db curl']],
  ['Hammer curl', 'load', ['hammer curl']],
  ['Triceps pushdown', 'load', ['pushdown', 'tricep pushdown', 'triceps pushdown', 'rope pushdown', 'cable pushdown']],
  ['Skull crusher', 'load', ['skull crusher', 'skullcrusher', 'lying triceps extension']],
  ['Lateral raise', 'load', ['lateral raise', 'side raise', 'lat raise', 'side lateral']],
  ['Face pull', 'load', ['face pull']],
  ['Leg press', 'load', ['leg press']],
  ['Leg curl', 'load', ['leg curl', 'hamstring curl']],
  ['Leg extension', 'load', ['leg extension', 'quad extension']],
  ['Calf raise', 'load', ['calf raise']],
  ['Hip thrust', 'load', ['hip thrust', 'glute bridge']],
  ['Lunge', 'load', ['lunge', 'walking lunge']],
  ['Bulgarian split squat', 'load', ['bulgarian split squat', 'split squat', 'bss']],
  ['Kettlebell swing', 'load', ['kettlebell swing', 'kb swing', 'swing']],
  ["Farmer's carry", 'load', ['farmer carry', 'farmers carry', "farmer's carry", 'farmer walk', 'farmers walk']],
  ['Pull-up', 'bw', ['pull up', 'pullup', 'pull-up', 'weighted pull up']],
  ['Chin-up', 'bw', ['chin up', 'chinup', 'chin-up']],
  ['Push-up', 'bw', ['push up', 'pushup', 'push-up']],
  ['Dip', 'bw', ['dip', 'weighted dip']],
  ['Inverted row', 'bw', ['inverted row', 'ring row']],
  ['Sit-up', 'bw', ['sit up', 'situp', 'sit-up']],
  ['Hanging leg raise', 'bw', ['hanging leg raise', 'leg raise']],
  ['Burpee', 'bw', ['burpee']],
  ['Plank', 'timed', ['plank']],
  ['Side plank', 'timed', ['side plank']],
  ['Wall sit', 'timed', ['wall sit']],
  ['Dead hang', 'timed', ['dead hang', 'hang']],
  ['Run', 'cardio', ['run', 'ran', 'running', 'jog', 'jogged', 'jogging', 'treadmill']],
  ['Walk', 'cardio', ['walk', 'walked', 'walking']],
  ['Bike', 'cardio', ['bike', 'biked', 'cycling', 'cycled', 'bike ride', 'spin']],
  ['Rowing machine', 'cardio', ['rowing', 'rower', 'erg', 'rowing machine']],
  ['Swim', 'cardio', ['swim', 'swam', 'swimming']],
  ['Jump rope', 'cardio', ['jump rope', 'skipping', 'skip rope']],
  ['Elliptical', 'cardio', ['elliptical']],
  ['Stair climber', 'cardio', ['stairmaster', 'stair climber', 'stairs']],
];

/** Normalized identity for an exercise name: lowercase, letters/digits only, singular. */
export function exKey(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/([^s])s$/, '$1');
}

export function catalogEntry(name) {
  const k = exKey(name);
  return CATALOG.find(([c, , al]) => exKey(c) === k || al.some(a => exKey(a) === k)) || null;
}
export const kindOf = name => (catalogEntry(name) || [null, 'load'])[1];
