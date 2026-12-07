// The width lookup with the shop's data files loaded. Server only.
import specs from '../data/specs.json';
import modelSpecs from '../data/model-specs.json';
import { widthIndex, widthInches } from './widths';

// data/model-specs.json (by model, each size with its source) is the main file.
const fromSpecs = Object.fromEntries(Object.entries(modelSpecs).filter(([, s]) => s?.width_in).map(([m, s]) => [m, { width: s.width_in }]));
const byModel = widthIndex(specs, fromSpecs);
export const unitWidth = (unit) => widthInches(unit, { specs, byModel });
export const withWidths = (units) => units.map((u) => ({ ...u, widthIn: unitWidth(u) }));
