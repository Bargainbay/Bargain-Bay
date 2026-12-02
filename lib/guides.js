// Buying guides. Warranty, return and delivery figures are imported from the code that enforces them.
import { REFURBISHED_WARRANTY_MONTHS, PICKUP_ADDRESS } from './constants';
import { DOA_REPORT_HOURS } from './return-rules';
import { DELIVERY_SCOPE } from './delivery-scope';

const R = REFURBISHED_WARRANTY_MONTHS;

export const GUIDES = [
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
