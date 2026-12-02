// What a delivery does and does not include, in the words customers read. NO imports:
// the checkout page renders it in the browser, the invoice PDF and emails on the server.
// One definition, so a page and the paperwork can never promise different things.
export const DELIVERY_SCOPE = {
  title: 'What delivery includes',
  included: 'Standard local delivery is room of choice: we carry your appliance into the room you choose, unbox it, set it in place and remove the packaging.',
  extrasIntro: 'Delivery does NOT include the services below. Each is an additional charge, done only if it is listed on your invoice or order:',
  extras: [
    'Installation or hookup (water, gas, electrical or venting, stacking and mounting)',
    'Haul-away of your old appliance',
    'Door removal (appliance doors or doors in your home) or handrail removal to get the unit in'
  ],
  book: 'Need one of these? Ask us before your delivery day so it can be added and booked.'
};
