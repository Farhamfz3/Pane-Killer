// Calculator + unit/currency conversion for the search box.
// evaluate("20 x 17") -> { value: 340 }, convert("11 pounds to kg") -> {...}

/* ───────────────────────── expression parser ───────────────────────── */
const FUNCS = {
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sind: x => Math.sin((x * Math.PI) / 180),
  cosd: x => Math.cos((x * Math.PI) / 180),
  tand: x => Math.tan((x * Math.PI) / 180),
  log: Math.log10,
  lg: Math.log10,
  log2: Math.log2,
  ln: Math.log,
  exp: Math.exp,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  min: (...a) => Math.min(...a),
  max: (...a) => Math.max(...a),
  avg: (...a) => a.reduce((s, x) => s + x, 0) / a.length,
};
const CONSTS = { pi: Math.PI, 'π': Math.PI, e: Math.E, tau: Math.PI * 2, phi: (1 + Math.sqrt(5)) / 2 };

function tokenize(src) {
  const s = src
    .replace(/[×✕✖]/g, '*')
    .replace(/[÷]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/\*\*/g, '^');
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    // numbers: 1,234.5  .5  1e3
    const num = /^(\d{1,3}(,\d{3})+(\.\d+)?|\d*\.?\d+(e[+-]?\d+)?)/i.exec(s.slice(i));
    if (num && /[\d.]/.test(c)) {
      out.push({ t: 'num', v: parseFloat(num[0].replace(/,/g, '')) });
      i += num[0].length;
      continue;
    }
    const word = /^[a-zπ][a-z0-9]*/i.exec(s.slice(i));
    if (word) {
      const w = word[0].toLowerCase();
      // "x" between numbers means multiply ("20 x 17", "20x17")
      if (w === 'x') out.push({ t: 'op', v: '*' });
      else if (w === 'mod') out.push({ t: 'op', v: 'mod' });
      else if (w === 'of') out.push({ t: 'op', v: 'of' });
      else if (/^x\d/.test(w) && out.length && out[out.length - 1].t === 'num') {
        // "20x17" lexes as one word "x17"
        out.push({ t: 'op', v: '*' });
        i += 1;
        continue;
      } else out.push({ t: 'id', v: w });
      i += word[0].length;
      continue;
    }
    if ('+-*/^%(),!'.includes(c)) {
      out.push({ t: c === '(' || c === ')' || c === ',' ? c : 'op', v: c });
      i++;
      continue;
    }
    throw new Error('bad char ' + c);
  }
  return out;
}

// Precedence climbing. Percent literals are tagged so "150 + 10%" = 165.
function parse(tokens) {
  let p = 0;
  const peek = () => tokens[p];
  const next = () => tokens[p++];
  const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
  let ops = 0;

  function primary() {
    const t = next();
    if (!t) throw new Error('end');
    if (t.t === 'num') return { v: t.v };
    if (t.t === '(') {
      const v = expr();
      if (!peek() || peek().t !== ')') throw new Error(')');
      next();
      return { v: v.v, paren: true };
    }
    if (t.t === 'op' && (t.v === '-' || t.v === '+')) {
      ops++;
      const v = unary();
      return { v: t.v === '-' ? -v.v : v.v };
    }
    if (t.t === 'id') {
      if (t.v in CONSTS) return { v: CONSTS[t.v] };
      if (t.v in FUNCS) {
        ops++;
        if (peek() && peek().t === '(') {
          next();
          const args = [];
          if (peek() && peek().t !== ')') {
            args.push(expr().v);
            while (peek() && peek().t === ',') {
              next();
              args.push(expr().v);
            }
          }
          if (!peek() || peek().t !== ')') throw new Error(')');
          next();
          return { v: FUNCS[t.v](...args) };
        }
        return { v: FUNCS[t.v](unary().v) }; // "sqrt 16"
      }
    }
    throw new Error('unexpected');
  }
  function postfix() {
    let n = primary();
    for (;;) {
      if (isOp('!')) {
        next();
        ops++;
        let f = 1;
        if (n.v < 0 || n.v > 170 || !Number.isInteger(n.v)) throw new Error('!');
        for (let k = 2; k <= n.v; k++) f *= k;
        n = { v: f };
      } else if (isOp('%')) {
        // "%" followed by a number/paren is modulo, otherwise percent
        const after = tokens[p + 1];
        if (after && (after.t === 'num' || after.t === '(' || after.t === 'id')) break;
        next();
        ops++;
        n = { v: n.v / 100, pct: true };
      } else break;
    }
    return n;
  }
  function power() {
    const base = postfix();
    if (isOp('^')) {
      next();
      ops++;
      const e = unary();
      return { v: Math.pow(base.v, e.v) };
    }
    return base;
  }
  function unary() {
    if (isOp('-')) {
      next();
      ops++;
      return { v: -unary().v };
    }
    if (isOp('+')) {
      next();
      return unary();
    }
    return power();
  }
  // implicit multiplication: 2(3+4), 2pi, (1+2)(3+4)
  function implicit() {
    let n = unary();
    while (peek() && (peek().t === '(' || (peek().t === 'id' && (peek().v in CONSTS || peek().v in FUNCS)))) {
      ops++;
      n = { v: n.v * unary().v };
    }
    return n;
  }
  function term() {
    let n = implicit();
    for (;;) {
      const t = peek();
      if (!t || t.t !== 'op' || !['*', '/', '%', 'mod', 'of'].includes(t.v)) break;
      next();
      ops++;
      const r = implicit();
      if (t.v === '*') n = { v: n.v * r.v };
      else if (t.v === '/') n = { v: n.v / r.v };
      else if (t.v === 'of') n = { v: n.v * r.v }; // "20% of 150"
      else n = { v: ((n.v % r.v) + r.v) % r.v };
    }
    return n;
  }
  function expr() {
    let n = term();
    for (;;) {
      const t = peek();
      if (!t || t.t !== 'op' || (t.v !== '+' && t.v !== '-')) break;
      next();
      ops++;
      const r = term();
      const delta = r.pct && !r.paren ? n.v * r.v : r.v; // 150 + 10% = 165
      n = { v: t.v === '+' ? n.v + delta : n.v - delta };
    }
    return n;
  }
  const result = expr();
  if (p !== tokens.length) throw new Error('trailing');
  return { value: result.v, ops };
}

/** Evaluate a math expression; null if it isn't one (or is just a number). */
export function evaluate(src) {
  const s = String(src || '').trim().replace(/=\s*$/, '');
  if (!s || !/[\d)πe]/i.test(s)) return null;
  try {
    const { value, ops } = parse(tokenize(s));
    if (!ops || !Number.isFinite(value)) return null;
    return { value };
  } catch {
    return null;
  }
}

/* ───────────────────────── units ───────────────────────── */
// [dimension, factor to the base unit, display name, ...aliases]
const UNIT_TABLE = [
  // length (m)
  ['length', 1e-9, 'nm', 'nanometer', 'nanometers', 'nanometre', 'nanometres'],
  ['length', 1e-6, 'µm', 'um', 'micron', 'microns', 'micrometer', 'micrometers'],
  ['length', 1e-3, 'mm', 'millimeter', 'millimeters', 'millimetre', 'millimetres'],
  ['length', 1e-2, 'cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres'],
  ['length', 1, 'm', 'meter', 'meters', 'metre', 'metres'],
  ['length', 1e3, 'km', 'kilometer', 'kilometers', 'kilometre', 'kilometres', 'kms', 'k'],
  ['length', 0.0254, 'in', 'inch', 'inches', '"', '″'],
  ['length', 0.3048, 'ft', 'foot', 'feet', "'", '′'],
  ['length', 0.9144, 'yd', 'yard', 'yards', 'yds'],
  ['length', 1609.344, 'mi', 'mile', 'miles'],
  ['length', 1852, 'nmi', 'nautical mile', 'nautical miles'],
  // mass (kg)
  ['mass', 1e-6, 'mg', 'milligram', 'milligrams'],
  ['mass', 1e-3, 'g', 'gram', 'grams', 'gr', 'grs', 'gs'],
  ['mass', 1, 'kg', 'kilogram', 'kilograms', 'kilo', 'kilos', 'kgs'],
  ['mass', 1000, 't', 'tonne', 'tonnes', 'metric ton', 'metric tons'],
  ['mass', 0.028349523125, 'oz', 'ounce', 'ounces', 'ozs'],
  ['mass', 0.45359237, 'lb', 'pound', 'pounds', 'lbs', 'ib', 'ibs'],
  ['mass', 6.35029318, 'st', 'stone', 'stones'],
  ['mass', 907.18474, 'US ton', 'ton', 'tons', 'short ton', 'short tons'],
  // volume (l)
  ['volume', 1e-3, 'ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres', 'cc', 'cm3', 'cm³'],
  ['volume', 1e-2, 'cl', 'centiliter', 'centiliters'],
  ['volume', 0.1, 'dl', 'deciliter', 'deciliters'],
  ['volume', 1, 'L', 'l', 'liter', 'liters', 'litre', 'litres', 'ltr'],
  ['volume', 1000, 'm³', 'm3', 'cubic meter', 'cubic meters', 'cubic metre', 'cubic metres'],
  ['volume', 0.00492892159375, 'tsp', 'teaspoon', 'teaspoons'],
  ['volume', 0.01478676478125, 'tbsp', 'tablespoon', 'tablespoons', 'tbs'],
  ['volume', 0.0295735295625, 'fl oz', 'floz', 'fluid ounce', 'fluid ounces'],
  ['volume', 0.2365882365, 'cup', 'cups'],
  ['volume', 0.473176473, 'pt', 'pint', 'pints'],
  ['volume', 0.946352946, 'qt', 'quart', 'quarts'],
  ['volume', 3.785411784, 'gal', 'gallon', 'gallons', 'gals'],
  ['volume', 4.54609, 'imp gal', 'imperial gallon', 'imperial gallons', 'uk gallon', 'uk gallons'],
  // speed (m/s)
  ['speed', 1, 'm/s', 'mps', 'meters per second', 'metres per second'],
  ['speed', 1 / 3.6, 'km/h', 'kmh', 'kph', 'kmph', 'kilometers per hour', 'kilometres per hour'],
  ['speed', 0.44704, 'mph', 'mi/h', 'miles per hour'],
  ['speed', 0.514444444, 'kn', 'knot', 'knots', 'kt', 'kts'],
  ['speed', 0.3048, 'ft/s', 'fps', 'feet per second'],
  // data (bytes)
  ['data', 1 / 8, 'bit', 'bits'],
  ['data', 1, 'B', 'b', 'byte', 'bytes'],
  ['data', 1e3, 'KB', 'kb', 'kilobyte', 'kilobytes'],
  ['data', 1e6, 'MB', 'mb', 'megabyte', 'megabytes', 'megs', 'meg'],
  ['data', 1e9, 'GB', 'gb', 'gigabyte', 'gigabytes', 'gigs', 'gig'],
  ['data', 1e12, 'TB', 'tb', 'terabyte', 'terabytes'],
  ['data', 1024, 'KiB', 'kib'],
  ['data', 1024 ** 2, 'MiB', 'mib'],
  ['data', 1024 ** 3, 'GiB', 'gib'],
  ['data', 1024 ** 4, 'TiB', 'tib'],
  // time (s)
  ['time', 1e-3, 'ms', 'millisecond', 'milliseconds'],
  ['time', 1, 's', 'sec', 'secs', 'second', 'seconds'],
  ['time', 60, 'min', 'mins', 'minute', 'minutes'],
  ['time', 3600, 'h', 'hr', 'hrs', 'hour', 'hours'],
  ['time', 86400, 'days', 'day', 'd'],
  ['time', 604800, 'weeks', 'week', 'wk', 'wks'],
  ['time', 2629746, 'months', 'month', 'mo'],
  ['time', 31556952, 'years', 'year', 'yr', 'yrs'],
  // area (m²)
  ['area', 1e-4, 'cm²', 'cm2', 'sq cm', 'square centimeters'],
  ['area', 1, 'm²', 'm2', 'sq m', 'square meter', 'square meters', 'square metre', 'square metres', 'sqm'],
  ['area', 1e6, 'km²', 'km2', 'sq km', 'square kilometers', 'square kilometres'],
  ['area', 1e4, 'ha', 'hectare', 'hectares'],
  ['area', 4046.8564224, 'acres', 'acre', 'ac'],
  ['area', 0.09290304, 'ft²', 'ft2', 'sq ft', 'sqft', 'square foot', 'square feet'],
  ['area', 0.00064516, 'in²', 'in2', 'sq in', 'square inch', 'square inches'],
  ['area', 2589988.110336, 'mi²', 'mi2', 'sq mi', 'square mile', 'square miles'],
  // energy (J)
  ['energy', 1, 'J', 'j', 'joule', 'joules'],
  ['energy', 1000, 'kJ', 'kj', 'kilojoule', 'kilojoules'],
  ['energy', 4.184, 'cal', 'calorie', 'calories'],
  ['energy', 4184, 'kcal', 'kilocalorie', 'kilocalories', 'kcals'],
  ['energy', 3600, 'Wh', 'wh', 'watt hour', 'watt hours'],
  ['energy', 3.6e6, 'kWh', 'kwh', 'kilowatt hour', 'kilowatt hours'],
  // power (W)
  ['power', 1, 'W', 'w', 'watt', 'watts'],
  ['power', 1000, 'kW', 'kw', 'kilowatt', 'kilowatts'],
  ['power', 745.69987158, 'hp', 'horsepower', 'bhp'],
  // pressure (Pa)
  ['pressure', 1, 'Pa', 'pa', 'pascal', 'pascals'],
  ['pressure', 1000, 'kPa', 'kpa', 'kilopascal', 'kilopascals'],
  ['pressure', 1e5, 'bar', 'bars'],
  ['pressure', 6894.757293168, 'psi'],
  ['pressure', 101325, 'atm', 'atmosphere', 'atmospheres'],
  // angle (deg)
  ['angle', 1, '°', 'deg', 'degree', 'degrees'],
  ['angle', 180 / Math.PI, 'rad', 'radian', 'radians'],
  // torque (N·m)
  ['torque', 1, 'N·m', 'nm torque', 'newton meter', 'newton meters', 'n m', 'n·m'],
  ['torque', 1.3558179483, 'lb·ft', 'lb ft', 'lbft', 'ft lb', 'ftlb', 'foot pounds', 'pound feet'],
];
const TEMP = [
  ['C', 'c', '°c', 'celsius', 'centigrade', 'degrees c', 'degree c', 'deg c', 'degc'],
  ['F', 'f', '°f', 'fahrenheit', 'degrees f', 'degree f', 'deg f', 'degf'],
  ['K', 'k', 'kelvin', 'kelvins'],
];
const toKelvin = { C: v => v + 273.15, F: v => ((v - 32) * 5) / 9 + 273.15, K: v => v };
const fromKelvin = { C: v => v - 273.15, F: v => ((v - 273.15) * 9) / 5 + 32, K: v => v };

// Currencies (rates come from the network; see setRates)
const CURRENCIES = {
  USD: ['usd', 'us$', 'us dollar', 'us dollars', 'american dollars', 'bucks'],
  CAD: ['cad', 'c$', 'ca$', 'canadian dollar', 'canadian dollars', 'loonies'],
  EUR: ['eur', '€', 'euro', 'euros'],
  GBP: ['gbp', '£', 'british pound', 'british pounds', 'pounds sterling', 'quid', 'pound', 'pounds'],
  JPY: ['jpy', '¥', 'yen', 'japanese yen'],
  AUD: ['aud', 'a$', 'australian dollar', 'australian dollars'],
  NZD: ['nzd', 'new zealand dollars'],
  CHF: ['chf', 'swiss franc', 'swiss francs'],
  CNY: ['cny', 'rmb', 'yuan', 'renminbi'],
  INR: ['inr', '₹', 'rupee', 'rupees', 'indian rupees'],
  MXN: ['mxn', 'mexican peso', 'mexican pesos', 'pesos'],
  BRL: ['brl', 'real', 'reais'],
  KRW: ['krw', '₩', 'won'],
  SEK: ['sek', 'swedish krona'],
  NOK: ['nok', 'norwegian krone'],
  DKK: ['dkk', 'danish krone'],
  PLN: ['pln', 'zloty', 'złoty'],
  HKD: ['hkd'],
  SGD: ['sgd'],
  ZAR: ['zar', 'rand'],
  TRY: ['try', 'lira', 'turkish lira'],
  RUB: ['rub', 'ruble', 'rubles', 'rouble', 'roubles'],
  PHP: ['php', 'philippine peso', 'philippine pesos'],
  THB: ['thb', 'baht'],
  CZK: ['czk', 'koruna'],
  HUF: ['huf', 'forint'],
  ILS: ['ils', 'shekel', 'shekels'],
  AED: ['aed', 'dirham', 'dirhams'],
};
let rates = null; // { USD: 1, CAD: 1.37, ... } relative to USD
export function setRates(r) {
  rates = r;
}
export const currencyCodes = () => Object.keys(CURRENCIES);

const lookup = new Map(); // alias -> [{dim, factor, name}]
const add = (alias, u) => {
  const k = alias.toLowerCase();
  if (!lookup.has(k)) lookup.set(k, []);
  lookup.get(k).push(u);
};
for (const [dim, factor, name, ...aliases] of UNIT_TABLE) {
  const u = { dim, factor, name };
  add(name, u);
  for (const a of aliases) add(a, u);
}
for (const [name, ...aliases] of TEMP) {
  const u = { dim: 'temp', name: name === 'K' ? 'K' : '°' + name, temp: name };
  add(name, u);
  for (const a of aliases) add(a, u);
}
for (const [code, aliases] of Object.entries(CURRENCIES)) {
  const u = { dim: 'money', name: code, code };
  add(code, u);
  for (const a of aliases) add(a, u);
}
add('$', { dim: 'money', name: 'USD', code: 'USD' });
add('dollar', { dim: 'money', name: 'USD', code: 'USD' });
add('dollars', { dim: 'money', name: 'USD', code: 'USD' });

const unitsFor = s => lookup.get(s.trim().toLowerCase().replace(/\.$/, '').replace(/\s+/g, ' ')) || [];

// What "11 lb" (with no target) converts to.
const DEFAULT_TARGET = {
  m: 'ft', km: 'mi', cm: 'in', mm: 'in', in: 'cm', ft: 'm', yd: 'm', mi: 'km',
  kg: 'lb', g: 'oz', lb: 'kg', oz: 'g', st: 'kg', t: 'US ton', 'US ton': 't',
  L: 'gal', ml: 'fl oz', gal: 'L', 'fl oz': 'ml', cup: 'ml', tsp: 'ml', tbsp: 'ml', pt: 'L', qt: 'L',
  'km/h': 'mph', mph: 'km/h', 'm/s': 'km/h', kn: 'km/h',
  '°C': '°F', '°F': '°C', K: '°C',
  kWh: 'J', kcal: 'kJ', kJ: 'kcal', cal: 'J', hp: 'kW', kW: 'hp', W: 'hp',
  psi: 'bar', bar: 'psi', kPa: 'psi', atm: 'kPa',
  'ft²': 'm²', 'm²': 'ft²', acres: 'ha', ha: 'acres', 'km²': 'mi²', 'mi²': 'km²',
  GB: 'MB', MB: 'KB', TB: 'GB', KB: 'B', GiB: 'GB',
  h: 'min', min: 's', days: 'h', weeks: 'days', years: 'days', months: 'days',
  '°': 'rad', rad: '°', 'N·m': 'lb·ft', 'lb·ft': 'N·m',
  USD: 'CAD', CAD: 'USD', EUR: 'CAD', GBP: 'CAD',
};

function convertValue(v, from, to) {
  if (from.dim === 'temp') return fromKelvin[to.temp](toKelvin[from.temp](v));
  if (from.dim === 'money') {
    if (!rates || !rates[from.code] || !rates[to.code]) return NaN;
    return (v / rates[from.code]) * rates[to.code];
  }
  return (v * from.factor) / to.factor;
}

function pickPair(fromList, toList) {
  for (const f of fromList) for (const t of toList) if (f.dim === t.dim && f.name !== t.name) return [f, t];
  return null;
}

// Split "11 pounds" / "11lb" / "5+5 kg" / "$20" into value + unit text.
function splitAmount(text) {
  const t = text.trim();
  const pre = /^([$€£¥₹₩])\s*(.+)$/.exec(t); // "$20"
  if (pre) {
    const v = evaluate(pre[2]) || (isNum(pre[2]) ? { value: num(pre[2]) } : null);
    if (v) return [{ value: v.value, unit: pre[1] }];
  }
  const out = [];
  // try the longest unit suffix first: "5 fl oz", "3 square feet"
  const words = t.split(/\s+/);
  for (let k = Math.min(3, words.length - 1); k >= 1; k--) {
    const unit = words.slice(-k).join(' ');
    const amount = words.slice(0, -k).join(' ');
    const v = isNum(amount) ? { value: num(amount) } : evaluate(amount);
    if (v && unitsFor(unit).length) out.push({ value: v.value, unit });
  }
  // glued: "11lb", "100f", "5'"
  const g = /^(.*?[\d.)])\s*([a-zA-Z°µ²³'"′″$€£¥₹₩/·][a-zA-Z°µ²³/·\s]*)$/.exec(t);
  if (g) {
    const v = isNum(g[1]) ? { value: num(g[1]) } : evaluate(g[1]);
    if (v && unitsFor(g[2]).length) out.push({ value: v.value, unit: g[2] });
  }
  return out;
}
const isNum = s => /^-?(\d{1,3}(,\d{3})+|\d*)(\.\d+)?$/.test(s.trim()) && /\d/.test(s);
const num = s => parseFloat(s.replace(/,/g, ''));

/** "11 pounds to kg", "100f in c", "5 usd to cad", "3 cups" -> conversion or null */
export function convert(src) {
  const s = String(src || '').trim().replace(/\s+/g, ' ');
  if (!/\d/.test(s)) return null;
  const words = s.split(' ');
  // "<amount unit> to/in/as/= <unit>"; try every connector, last one first.
  for (let i = words.length - 2; i >= 1; i--) {
    if (!/^(to|in|into|as|=|->|→|is)$/i.test(words[i])) continue;
    const toText = words.slice(i + 1).join(' ');
    const toList = unitsFor(toText);
    if (!toList.length) continue;
    for (const a of splitAmount(words.slice(0, i).join(' '))) {
      const pair = pickPair(unitsFor(a.unit), toList);
      if (pair) return result(a.value, pair[0], pair[1]);
    }
  }
  // "11 lb" on its own: show the usual counterpart
  for (const a of splitAmount(s)) {
    for (const from of unitsFor(a.unit)) {
      const targetName = DEFAULT_TARGET[from.name];
      if (!targetName) continue;
      const to = unitsFor(targetName).find(u => u.dim === from.dim) || unitsFor(targetName.replace('°', ''))[0];
      if (to && to.dim === from.dim) return result(a.value, from, to, true);
    }
  }
  return null;
}

function result(value, from, to, implied = false) {
  const out = convertValue(value, from, to);
  return {
    value: out,
    from: from.name,
    to: to.name,
    input: value,
    dim: from.dim,
    implied,
    pending: from.dim === 'money' && !Number.isFinite(out),
  };
}

/* ───────────────────────── formatting ───────────────────────── */
export function fmt(v) {
  if (!Number.isFinite(v)) return String(v);
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e15 || a < 1e-6)) return v.toExponential(6).replace(/\.?0+e/, 'e');
  const digits = a >= 1000 ? 2 : a >= 1 ? 6 : 8;
  const r = Number(v.toFixed(digits));
  return r.toLocaleString('en-US', { maximumFractionDigits: digits });
}
export const plain = v => (Number.isFinite(v) ? String(Number(v.toPrecision(12))) : String(v));
