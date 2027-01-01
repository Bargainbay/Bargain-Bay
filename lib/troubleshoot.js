// Phone troubleshooting: the checks a caller can safely do themselves, one at a
// time. NO imports. Nothing here asks anyone to open a panel, touch wiring or a
// gas fitting, or keep running something that smells of burning.
const G = (match, steps) => ({ match, steps });

const GUIDES = {
  refrigerator: [
    G(/warm|not cold|cooling|cold|temperature|spoil/, [
      'Is the light on inside? If not, check the plug, and the breaker in the panel.',
      'Check the temperature setting. The fridge should be around the middle, not off, and any demo or Sabbath mode off.',
      'Make sure the doors close fully and nothing is blocking the air vents inside.',
      'Is there a few inches of space behind and above it for air?',
      'If it was just delivered or moved, it can take up to 24 hours to get cold.'
    ]),
    G(/leak|water|puddle/, [
      'Is the water coming from inside or underneath?',
      'If it has a water line, turn off the water valve behind it and see if the leak stops.',
      'Check the drain area at the bottom of the fresh food section for ice or spills, and that the fridge is level.'
    ]),
    G(/ice|dispenser/, [
      'Is the ice maker switched on, and the arm or paddle down?',
      'Is the water valve behind the fridge fully open and the line not kinked?',
      'A new ice maker or water line can take 24 hours to make its first ice.'
    ]),
    G(/nois|loud|buzz|hum|rattl|click/, [
      'Is it level, and not touching the wall or cabinets?',
      'Move anything on top or inside that could vibrate.',
      'Humming and the odd click or gurgle are normal. Does it sound different from that?'
    ]),
    G(/frost|frozen|ice build/, [
      'Check the door seals are clean and the doors close fully.',
      'Make sure food is not holding a door open or blocking a vent.'
    ])
  ],
  washer: [
    G(/start|power|won.?t turn|dead/, [
      'Is it plugged in, and the breaker on?',
      'Close the door or lid firmly until it clicks.',
      'Check that control lock or delay start is not on.',
      'Are both water taps open?'
    ]),
    G(/drain|water (left|stays|in)|spin/, [
      'Is the drain hose kinked or squashed behind the machine?',
      'Is the load bunched to one side? Spread it out and run spin again.',
      'If there is a small filter door at the bottom front, put towels down before opening it and clear anything caught.'
    ]),
    G(/leak|water|puddle/, [
      'Stop the cycle and turn off both water taps.',
      'Check the hose connections at the back are hand tight.',
      'Was a lot of soap used, or non HE soap in a front loader?'
    ]),
    G(/shak|vibrat|walk|bang|nois|loud/, [
      'Is it level, with all four feet touching the floor?',
      'If it is new, were the shipping bolts at the back taken out?',
      'Spread the load evenly and try a half load.'
    ])
  ],
  dryer: [
    G(/heat|not drying|damp|wet|long/, [
      'Clean the lint filter.',
      'Check the setting is not air fluff or no heat.',
      'Is the vent hose crushed, and does air come out of the vent outside?',
      'An electric dryer that turns but stays cold may have tripped half its breaker: switch it fully off and on once.'
    ]),
    G(/start|power|won.?t turn|dead/, [
      'Is it plugged in, and the breaker on?',
      'Close the door until it clicks, then hold Start for a couple of seconds.',
      'Check that control lock is off.'
    ]),
    G(/nois|loud|squeak|thump/, [
      'Check the drum and pockets for coins or anything hard.',
      'Is it level on all four feet?'
    ])
  ],
  dishwasher: [
    G(/drain|water (left|stays|in|bottom)/, [
      'Run a cancel or drain cycle once.',
      'Take out the bottom filter, rinse it, and put it back.',
      'Make sure the sink drain and garbage disposal are clear.'
    ]),
    G(/clean|dirty|spot|residue/, [
      'Clean the filter at the bottom.',
      'Check the spray arms turn freely and nothing blocks them.',
      'Run the sink hot water first, and use dishwasher detergent with rinse aid.'
    ]),
    G(/start|power|won.?t turn|dead/, [
      'Close the door firmly until it latches.',
      'Check control lock and delay start are off.',
      'Check the breaker, and any switch under the sink.'
    ]),
    G(/leak|water|puddle|foam|suds/, [
      'Stop the cycle and turn off the water under the sink.',
      'Was hand dish soap used? It foams over.',
      'Check the door seal is clean.'
    ])
  ],
  range: [
    G(/oven|bake|broil/, [
      'Is the clock set? Many ovens will not heat until it is.',
      'Check control lock, delay start and Sabbath mode are off.',
      'For an electric range, switch its breaker fully off and on once.'
    ]),
    G(/burner|element|cooktop|stove ?top|light|ignit|flame/, [
      'For a gas burner: if there is any gas smell, stop, leave and call the gas company. If there is none, make sure the burner cap sits flat and the holes are clean and dry.',
      'For electric coil elements: with it off and cold, check the element is pushed fully in.',
      'For glass or induction: check control lock is off, and for induction that the pot is magnetic.'
    ])
  ],
  microwave: [
    G(/./, [
      'Check the plug or breaker, and that the door latches fully.',
      'Check control lock and demo mode are off.',
      'Never open the casing. If it still does not heat, or it sparks, stop using it.'
    ])
  ],
  hood: [
    G(/./, [
      'Check the breaker and the switches on the hood.',
      'Take off the metal filter and wash it if the fan is weak.'
    ])
  ]
};

const ALIASES = [
  ['dishwasher', /dish ?washer/],
  ['microwave', /microwave|\botr\b/],
  ['hood', /hood|vent fan/],
  ['refrigerator', /fridge|refrigerat|freezer|wine|beverage/],
  ['dryer', /dryer/],
  ['washer', /washer|washing|laundry/],
  ['range', /range|stove|oven|cook ?top|burner/]
];

const DANGER = /gas smell|smell(s|ing)? (of )?gas|smok|spark|burning|fire|flood|shock/;

export function troubleshootSteps(appliance = '', symptom = '') {
  const said = `${appliance} ${symptom}`.toLowerCase();
  if (DANGER.test(said)) return { ok: false, danger: true, steps: [] };
  const kind = (ALIASES.find(([, re]) => re.test(String(appliance).toLowerCase())) || ALIASES.find(([, re]) => re.test(said)) || [])[0];
  if (!kind) return { ok: false, danger: false, steps: [] };
  const hit = GUIDES[kind].find((g) => g.match.test(String(symptom).toLowerCase()));
  return hit ? { ok: true, danger: false, kind, steps: hit.steps } : { ok: false, danger: false, kind, steps: [] };
}
