// Google product taxonomy ids (taxonomy-with-ids.en-US.txt) for our categories. No imports.
const IDS = {
  'Refrigerator': 686, 'Freezer': 681, 'Wine Cooler': 4539, 'Refrigerator Accessories': 3848,
  'Washer': 2549, 'Dryer': 2612, 'Laundry Centre': 2849, 'Washer Dryer Combo': 2849, 'All in One': 2849,
  'Laundry Pedestal': 500085, 'Air Dresser': 2706, 'Dishwasher': 680, 'Range': 685, 'Wall Oven': 683,
  'Cooktop': 679, 'Microwave': 753, 'Range Hood': 684, 'Range Hood Accessories': 8087, 'Vacuum': 619
};
export const HOUSEHOLD_APPLIANCES = 604;
export const googleCategoryId = (category) => IDS[category] || HOUSEHOLD_APPLIANCES;
