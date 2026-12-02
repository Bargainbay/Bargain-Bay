// The towns we write a local page for. Each says something true and specific about getting an
// appliance there from Pickering; a page that only swapped the town name would be a doorway page.
export const LOCAL_AREAS = [
  { slug: 'pickering', name: 'Pickering',
    intro: 'Our warehouse is here, at 1135 Squires Beach Rd. Book a time, see the actual appliance, and take it home the same visit if you have a vehicle that fits it.',
    getting: 'Pickup is free. If you would rather not move it yourself, local delivery covers all of Pickering.',
    nearby: 'Bay Ridges, Amberlea, Liverpool, Brock Ridge and Seaton' },
  { slug: 'ajax', name: 'Ajax',
    intro: 'Ajax is next door to our Pickering warehouse, so it is a short trip to see an appliance in person before you pay.',
    getting: 'Pick up free in Pickering, or have it delivered at our nearest-zone rate.',
    nearby: 'South Ajax, Pickering Village, Westney Heights and Audley' },
  { slug: 'whitby', name: 'Whitby',
    intro: 'Whitby homeowners and landlords shop our Pickering warehouse for name-brand appliances well under retail.',
    getting: 'It is a Highway 401 drive west to pick up, or we bring it to you.',
    nearby: 'Brooklin, Port Whitby, Blue Grass Meadows and Rolling Acres' },
  { slug: 'oshawa', name: 'Oshawa',
    intro: 'Furnishing a rental or replacing a dead fridge in Oshawa? Our tested stock is in Pickering and delivers to you.',
    getting: 'Pick up free in Pickering, or save the drive and book delivery.',
    nearby: 'Windfields, Taunton, McLaughlin and Lakeview' },
  { slug: 'scarborough', name: 'Scarborough',
    intro: 'We are just east of Scarborough in Pickering, with name-brand appliances that are tested before they are listed.',
    getting: 'Drive over to see it, or have it delivered to your house or condo. Check your building’s elevator booking rules first.',
    nearby: 'Agincourt, Malvern, West Hill, Guildwood and Birch Cliff' },
  { slug: 'markham', name: 'Markham',
    intro: 'Markham shoppers come to our Pickering warehouse for built-in and full-size appliances priced well under retail.',
    getting: 'Pick up free in Pickering, or book delivery and we bring it north to you.',
    nearby: 'Unionville, Cornell, Milliken and Box Grove' }
];
export const areaBySlug = (slug) => LOCAL_AREAS.find((a) => a.slug === slug) || null;
export const LOCAL_SECTIONS = ['refrigerators', 'ranges-ovens', 'washers-dryers', 'dishwashers'];
