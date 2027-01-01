// Buying guides, two new ones a month. Each new guide carries `date` (YYYY-MM-DD, the day it was
// published) and `collection` (a COLLECTIONS slug, or ''). Warranty, return and delivery figures are imported from the code that enforces them.
import { REFURBISHED_WARRANTY_MONTHS, PICKUP_ADDRESS } from './constants';
import { DOA_REPORT_HOURS, FINAL_SALE_OVER_PCT } from './return-rules';
import { DELIVERY_SCOPE } from './delivery-scope';

const R = REFURBISHED_WARRANTY_MONTHS;

export const GUIDES = [
  {
    slug: 'fridge-freezer-cold-garage', title: 'Can a fridge or freezer go in a cold garage in winter?', collection: 'refrigerators', date: '2027-01-01',
    summary: 'Why an unheated garage can upset a fridge or freezer in an Ontario winter, and what to check before you put one there.',
    sections: [
      { h: 'Why cold is a problem', p: 'A fridge is built to run in a certain range of room temperatures. In an unheated garage in January the air can be as cold as the inside of the fridge or colder, so the compressor runs very little or not at all. On many fridge-freezers that means the freezer section warms up and food can soften, while things in the fresh food section can freeze.' },
      { h: 'Find the temperature range for the model', p: 'Look in the owner’s manual or specification sheet for the lowest room temperature the maker allows. Some models are sold as garage ready and are designed for a wider range, but even those have limits, so compare the figure with how cold your garage really gets. Read what the manual and warranty say about garage use too.' },
      { h: 'Fridge or freezer?', p: 'A standalone freezer, especially a chest freezer, often copes with a cold room better than a fridge-freezer, because it has only one temperature to hold. That is not true of every model, so check the manual for this one as well. A fridge with no freezer section can still freeze drinks and produce when the room drops below freezing.' },
      { h: 'Before you plug it in', list: ['Use a grounded outlet the maker’s instructions allow, not a light-duty extension cord.', 'Have an electrician check if the breaker trips or the garage circuit is shared with power tools.', 'Set the unit level, off damp spots, with the clearance the manual asks for.', 'If it has been moved on its side or back, stand it upright and wait as long as the manual says before switching it on.'] },
      { h: 'Check what is happening inside', p: 'Put an inexpensive appliance thermometer in each compartment and look at it during a cold snap and again on a hot summer day. Food is generally kept safe at 4 °C or colder in a fridge and about -18 °C in a freezer. If the readings drift, move the food and the appliance somewhere within its range.' },
      { h: 'Somewhere better, if you have it', p: 'A basement or a heated room stays far steadier than a garage. Measure the stairs, doorways and turns before you choose a unit for downstairs.' }
    ]
  },
  {
    slug: 'scratch-and-dent-checklist', title: 'Scratch and dent appliances: what to check before you buy', collection: '', date: '2026-12-04',
    summary: 'Where the mark is, what it affects, what warranty you get and the questions to ask before you pay.',
    sections: [
      { h: 'Where is the mark?', p: 'A scratch or dent on a side that sits against a cabinet or wall may never be seen again. One on the front door or control panel will. Look at the photos of the actual unit, or come and see it.' },
      { h: 'Cosmetic or working damage', list: ['Doors should close flush and seal all the way round.', 'Check that a dent has not bent a hinge, a drawer track or a handle mount.', 'On a range, look over the glass top and oven door glass for chips or cracks.', 'On a fridge or freezer, check the back for crushed lines or a damaged cover.'] },
      { h: 'Check the fit too', p: 'A discount is no help if the unit does not fit. Measure the opening and every doorway and turn on the way in, and match the fuel and power to your kitchen or laundry.' },
      { h: 'Know the warranty and return rules', p: `New Scratch & Dent units carry a one-year warranty. Anything sold for more than ${FINAL_SALE_OVER_PCT}% off retail is final sale, so read the returns policy first. A dead-on-arrival unit reported within ${DOA_REPORT_HOURS} hours of pickup or delivery is eligible for exchange.` },
      { h: 'Questions to ask', list: ['What exactly is marked, and is there a photo of it?', 'Are all shelves, racks and parts included? Check the listing.', 'What does delivery include, and what costs extra?'] }
    ]
  },
  {
    slug: 'apartment-size-appliances', title: 'Apartment and condo appliances: what fits a small space', collection: '', date: '2026-12-04',
    summary: 'Narrow fridges, ranges, dishwashers and laundry for condos, apartments and basement suites.',
    sections: [
      { h: 'Common narrow widths', list: ['Fridges: many apartment models are about 24 to 28 inches wide.', 'Ranges: compact models are about 20 or 24 inches, against the usual 30.', 'Dishwashers: 24 inches is standard and 18 inches is the slim size.', 'Laundry: compact washers and dryers are often about 24 inches wide. These are typical sizes, so go by the figures for the exact model.'] },
      { h: 'Power and venting', p: 'Do not assume a smaller dryer plugs into an ordinary outlet or needs no duct. Check the model: some need 240 volts and a vent, while ventless and heat-pump models need no duct to outside.' },
      { h: 'Getting it into the building', list: ['Measure the elevator inside, including the height.', 'Book the elevator and ask about loading dock hours.', 'Measure the unit door, the hallway turn and the kitchen entry.'] },
      { h: 'Building rules', p: 'Some condos limit stacked laundry, water connections or who can do an installation. Ask management before you order.' }
    ]
  },
  {
    slug: 'measure-for-a-fridge', title: 'How to measure for a new fridge', collection: 'refrigerators',
    summary: 'Width, height, depth, door swing and the path in: what to measure before you buy.',
    sections: [
      { h: 'The opening', list: ['Width: measure at the top, middle and bottom and use the smallest number.', 'Height: floor to the underside of the cabinet above, at the front and the back.', 'Depth: wall to the front of the counter. A standard-depth fridge stands proud of the counter; a counter-depth one sits close to flush.'] },
      { h: 'Room to breathe and open', list: ['Leave the clearance the manufacturer asks for at the back, top and sides.', 'A door beside a wall may need extra space to open far enough to pull the drawers out.'] },
      { h: 'The way in', p: 'Measure every doorway, hallway turn and staircase between the truck and the kitchen. Check the fridge’s depth without the doors against your narrowest point.' },
      { h: 'Not sure?', p: 'Text us your measurements and the listing and we will check it with you.' }
    ]
  },
  {
    slug: 'condition-grades', title: 'Open box, scratch and dent, like new or refurbished?', collection: '',
    summary: 'What each condition label on Bargain Bay means and what warranty comes with it.',
    sections: [
      { h: 'New in Box', p: 'Unused and still in the factory packaging. One-year warranty.' },
      { h: 'New Open Box', p: 'Never used, but the box has been opened: a floor model, repackaged unit or return. One-year warranty.' },
      { h: 'New Scratch & Dent', p: 'Never used, with a cosmetic mark from shipping or handling, often on a side that sits against a cabinet. One-year warranty.' },
      { h: 'Like New', p: 'May show small signs of use. Certified tested and working. One-year warranty.' },
      { h: 'Refurbished', p: `Inspected, repaired where needed and tested back to working order. ${R}-month warranty.` },
      { h: 'If something is wrong on arrival', p: `Tell us about a dead-on-arrival unit within ${DOA_REPORT_HOURS} hours of pickup or delivery. Items more than 30% off retail are final sale; read the returns policy before you buy.` }
    ]
  },
  {
    slug: 'measure-for-a-range', title: 'Buying a range or wall oven: fit, power and gas', collection: 'ranges-ovens',
    summary: 'The checks that stop a range being the wrong size or the wrong fuel.',
    sections: [
      { h: 'Size', list: ['Most freestanding ranges are about 30 inches wide, but measure your gap.', 'For a wall oven, the cabinet cut-out matters more than the oven’s face. Compare it with the maker’s installation sheet for that model.'] },
      { h: 'Fuel and power', list: ['An electric range needs a 240-volt outlet, and the plug and cord must match it.', 'A gas range needs a gas line. In Ontario, have a licensed gas technician connect it.', 'A wall oven or cooktop is usually hard-wired: use a licensed electrician.'] },
      { h: 'Before delivery', p: `${DELIVERY_SCOPE.included} ${DELIVERY_SCOPE.extrasIntro} ${DELIVERY_SCOPE.extras.join('; ')}.` }
    ]
  },
  {
    slug: 'washer-dryer-fit', title: 'Washers and dryers: side by side, stacked or a laundry centre', collection: 'washers-dryers',
    summary: 'How to pick a laundry setup that fits your space and your hookups.',
    sections: [
      { h: 'Measure with the hoses', p: 'Add room behind for hoses, the cord and the dryer vent, and check the doors can open fully.' },
      { h: 'Stacking', p: 'Only stack a front-load washer and dryer that the maker says can be stacked, using the matching stacking kit.' },
      { h: 'Venting and power', list: ['A vented dryer needs a duct to outside. Ventless and heat-pump models do not.', 'Most full-size electric dryers need a 240-volt outlet.'] },
      { h: 'See it first', p: `You can book a visit to our warehouse at ${PICKUP_ADDRESS}.` }
    ]
  }
];
export const guideBySlug = (slug) => GUIDES.find((g) => g.slug === slug) || null;
