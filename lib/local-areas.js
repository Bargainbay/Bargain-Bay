// The towns we write a local page for. Each says something true and specific about getting an
// appliance there from Pickering; a page that only swapped the town name would be a doorway page.
export const LOCAL_AREAS = [
  { slug: 'pickering', name: 'Pickering',
    intro: 'Our warehouse is here, at 1135 Squires Beach Rd. Book a time, see the actual appliance, and take it home the same visit if you have a vehicle that fits it.',
    getting: 'Pickup is free. If you would rather not move it yourself, local delivery covers all of Pickering.',
    nearby: 'Bay Ridges, Amberlea, Liverpool, Brock Ridge and Seaton',
    drive: "From Highway 401, take the Brock Road exit and head to Squires Beach Road, off Bayly Street. If you are already in town, it is a quick stop to see an appliance before you decide.",
    homesH: "Newer builds and older bungalows",
    homes: "Pickering has everything from new homes in Seaton to older houses in Bay Ridges. In an older home, measure the kitchen opening and the side door before you choose a full-size fridge. In a new build, check the cabinet cut-out against the model sheet for wall ovens and dishwashers.",
    faqs: [
      { q: "Can I see an appliance before I buy it in Pickering?", a: "Yes. Our warehouse is on Squires Beach Road. Book a visit and the unit can be looked at in person." },
      { q: "Can I take it home the same day?", a: "If the unit is ready and you bring a vehicle and help suited to its size, book a pickup time with us. Pickup is free." }
    ],
    guides: ['scratch-and-dent-checklist', 'condition-grades', 'fridge-freezer-cold-garage'] },
  { slug: 'ajax', name: 'Ajax',
    intro: 'Ajax is next door to our Pickering warehouse, so it is a short trip to see an appliance in person before you pay.',
    getting: 'Pick up free in Pickering, or have it delivered at our nearest-zone rate.',
    nearby: 'South Ajax, Pickering Village, Westney Heights and Audley',
    drive: "Come west along Bayly Street, or take Highway 401 to the Brock Road exit. Squires Beach Road is just over the Ajax border.",
    homesH: "Family homes and basement suites",
    homes: "Many Ajax homes have a second kitchen or laundry in the basement. Measure the stairs and the turn at the bottom before you pick a fridge or range for downstairs, and check whether the laundry spot has a 240-volt outlet or room for a vent.",
    faqs: [
      { q: "Do you deliver into a basement in Ajax?", a: "Standard delivery is room of choice. Tell us about stairs and tight turns before delivery day so we can check the unit will fit." },
      { q: "Can you take my old appliance away?", a: "Haul-away is an extra charge. Ask us before delivery day so it can be added and booked." }
    ],
    guides: ['measure-for-a-fridge', 'washer-dryer-fit'] },
  { slug: 'whitby', name: 'Whitby',
    intro: 'Whitby homeowners and landlords shop our Pickering warehouse for name-brand appliances well under retail.',
    getting: 'It is a Highway 401 drive west to pick up, or we bring it to you.',
    nearby: 'Brooklin, Port Whitby, Blue Grass Meadows and Rolling Acres',
    drive: "Take Highway 401 west to the Brock Road exit in Pickering, then head to Squires Beach Road, off Bayly Street.",
    homesH: "Brooklin new builds to Port Whitby condos",
    homes: "If you have just moved into a newer home in Brooklin, check the gap left for each appliance and whether the range spot has gas, electric or both. In a condo near Port Whitby, ask your building about elevator booking and measure the elevator itself.",
    faqs: [
      { q: "How do I get an appliance to Whitby?", a: "Pick it up free in Pickering with a vehicle that fits it, or add local delivery at checkout. The fee is shown before you pay." },
      { q: "Can you install it?", a: "Installation and hookup are extra and only done if listed on your order or invoice. Gas appliances should be connected by a licensed gas technician." }
    ],
    guides: ['measure-for-a-range', 'measure-for-a-fridge'] },
  { slug: 'oshawa', name: 'Oshawa',
    intro: 'Furnishing a rental or replacing a dead fridge in Oshawa? Our tested stock is in Pickering and delivers to you.',
    getting: 'Pick up free in Pickering, or save the drive and book delivery.',
    nearby: 'Windfields, Taunton, McLaughlin and Lakeview',
    drive: "Take Highway 401 west to the Brock Road exit in Pickering, then head to Squires Beach Road, off Bayly Street.",
    homesH: "Rentals, student houses and older homes",
    homes: "Landlords and homeowners replacing a failed appliance usually need it to fit the old spot. Measure the one you have, note whether it is electric or gas, and check door and stair widths in older houses. Furnishing several units? Text us the list and we will tell you what is in stock.",
    faqs: [
      { q: "I am a landlord in Oshawa. Can I buy several appliances at once?", a: "Yes. Add them to one order or text us your list. Approved resellers can also apply for member pricing." },
      { q: "What if it arrives and does not work?", a: "Report a dead-on-arrival unit within 24 hours of pickup or delivery and it is eligible for exchange." }
    ],
    guides: ['condition-grades', 'washer-dryer-fit'] },
  { slug: 'scarborough', name: 'Scarborough',
    intro: 'We are just east of Scarborough in Pickering, with name-brand appliances that are tested before they are listed.',
    getting: 'Drive over to see it, or have it delivered to your house or condo. Check your building’s elevator booking rules first.',
    nearby: 'Agincourt, Malvern, West Hill, Guildwood and Birch Cliff',
    drive: "Take Highway 401 east to the Brock Road exit in Pickering, then head to Squires Beach Road, off Bayly Street.",
    homesH: "Condos, apartments and post-war houses",
    homes: "Scarborough condos often take narrower appliances, such as 24-inch fridges, ranges and stacked laundry. Houses from the post-war years can have tight side entrances and basement stairs. Measure the way in as carefully as the spot itself.",
    faqs: [
      { q: "Do you deliver to Scarborough condos?", a: "Yes. Book your building elevator first and tell us the booking time, any loading dock rules and the elevator size." },
      { q: "Do you have apartment-size appliances?", a: "Stock changes daily. Check the sizes on each listing, or text us the width you need." }
    ],
    guides: ['apartment-size-appliances', 'measure-for-a-fridge'] },
  { slug: 'markham', name: 'Markham',
    intro: 'Markham shoppers come to our Pickering warehouse for built-in and full-size appliances priced well under retail.',
    getting: 'Pick up free in Pickering, or book delivery and we bring it north to you.',
    nearby: 'Unionville, Cornell, Milliken and Box Grove',
    drive: "Take Highway 407 east to the Brock Road exit and head south into Pickering, or come across on Highway 7. Squires Beach Road is off Bayly Street, south of Highway 401.",
    homesH: "Built-ins and larger kitchens",
    homes: "For built-in ovens, cooktops and panel or counter-depth fridges, the cut-out matters more than the outside size. Compare your cabinet measurements with the maker's installation sheet for the exact model before you order.",
    faqs: [
      { q: "Will a built-in appliance fit my cabinet?", a: "Compare your cut-out with the installation sheet for that model. Send us your measurements and we will check them with you." },
      { q: "Is delivery to Markham available?", a: "Yes. Add local delivery at checkout and the fee for your postal code is shown before you pay." }
    ],
    guides: ['measure-for-a-range', 'measure-for-a-fridge'] }
];
export const areaBySlug = (slug) => LOCAL_AREAS.find((a) => a.slug === slug) || null;
export const LOCAL_SECTIONS = ['refrigerators', 'ranges-ovens', 'washers-dryers', 'dishwashers'];
