const numericSyntax = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;
export const maxResponseBytes = 2 * 1024 * 1024;

class NumberToken {
  constructor(text) {
    this.text = text;
  }
}

export function numberText(value) {
  return value instanceof NumberToken ? value.text : null;
}

// Delegate string escaping to JSON.parse. Only the bounded token reader handles structure,
// so numbers never enter JS floating point and duplicate decoded keys cannot disappear.
export function parseTradeJson(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > maxResponseBytes) throw new SyntaxError('Invalid JSON size');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new SyntaxError('Invalid JSON encoding');
  }
  const pattern = /[ \n\r\t]*("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null|[\[\]{},:])/y;
  let offset = 0;
  let token;
  const invalid = () => { throw new SyntaxError('Invalid or ambiguous trade JSON'); };
  function advance() {
    pattern.lastIndex = offset;
    const match = pattern.exec(text);
    token = match?.[1];
    if (match) offset = pattern.lastIndex;
  }
  function take(expected) {
    if (token !== expected) invalid();
    advance();
  }
  function list(depth, object) {
    const value = object ? Object.create(null) : [];
    const end = object ? '}' : ']';
    advance();
    if (token !== end) {
      for (;;) {
        if (object) {
          if (token?.[0] !== '"') invalid();
          const key = JSON.parse(token);
          if (Object.hasOwn(value, key)) invalid();
          advance();
          take(':');
          value[key] = read(depth + 1);
        } else {
          value.push(read(depth + 1));
        }
        if (token !== ',') break;
        advance();
      }
    }
    take(end);
    return value;
  }
  function read(depth) {
    if (!token || depth > 24) invalid();
    if (token === '{' || token === '[') return list(depth, token === '{');
    const value = token;
    advance();
    if (/^[-0-9]/.test(value)) return new NumberToken(value);
    if (value === 'true' || value === 'false' || value === 'null' || value[0] === '"') return JSON.parse(value);
    return invalid();
  }
  advance();
  const value = read(0);
  if (token || /[^ \n\r\t]/.test(text.slice(offset))) invalid();
  return value;
}

export function decimal(raw) {
  if (typeof raw !== 'string' || raw.length > 140) return null;
  const match = numericSyntax.exec(raw);
  if (!match || match[0] !== raw) return null;
  const [, sign, integer, fraction = '', exponentText = '0'] = match;
  const exponent = Number(exponentText);
  const digits = integer + fraction;
  if (digits.length > 128 || Math.abs(exponent) > 128) return null;
  const position = integer.length + exponent;
  const whole = (position > 0 ? digits.slice(0, position).padEnd(position, '0') : '0').replace(/^0+(?=\d)/, '');
  const remaining = (position < 0 ? '0'.repeat(-position) + digits : digits.slice(position)).replace(/0+$/, '');
  if (whole === '0' && !remaining) return '0';
  return sign + whole + (remaining ? '.' + remaining : '');
}

function alignedIntegers(left, right) {
  const [leftWhole, leftFraction = ''] = left.split('.');
  const [rightWhole, rightFraction = ''] = right.split('.');
  const scale = Math.max(leftFraction.length, rightFraction.length);
  return [
    BigInt(leftWhole + leftFraction.padEnd(scale, '0')),
    BigInt(rightWhole + rightFraction.padEnd(scale, '0'))
  ];
}

export function compareDecimals(left, right) {
  const [a, b] = alignedIntegers(left, right);
  return a === b ? 0 : a > b ? 1 : -1;
}

const percentScale = 10000n;

function displayPercent(units) {
  const negative = units < 0n;
  const display = (negative ? -units : units).toString().padStart(3, '0');
  return (negative ? '-' : '') + display.slice(0, -2) + '.' + display.slice(-2);
}

function roundedPercent(numerator, denominator) {
  const negative = numerator < 0n;
  const scaled = (negative ? -numerator : numerator) * percentScale;
  const units = scaled / denominator;
  const half = (scaled % denominator) * 2n;
  const rounded = units + (half > denominator || (half === denominator && units % 2n === 1n) ? 1n : 0n);
  return displayPercent(negative ? -rounded : rounded);
}

export function annualGrowth(previous, current) {
  const [base, latest] = alignedIntegers(previous, current);
  return base > 0n ? roundedPercent(latest - base, base) : null;
}

export function sharePointChange(previousPart, previousWorld, currentPart, currentWorld) {
  const [partA, worldA] = alignedIntegers(previousPart, previousWorld);
  const [partB, worldB] = alignedIntegers(currentPart, currentWorld);
  return worldA > 0n && worldB > 0n
    ? roundedPercent(partB * worldA - partA * worldB, worldA * worldB) : null;
}

export function twoYearGrowth(previous, current) {
  const [base, latest] = alignedIntegers(previous, current);
  if (base <= 0n || latest < 0n) return null;
  const numerator = latest * percentScale ** 2n;
  const squared = numerator / base;
  // Integer square root, then test the exact squared halfway point for half-even rounding.
  let floor = squared === 0n ? 0n : 1n << BigInt(Math.ceil(squared.toString(2).length / 2));
  if (floor > 0n) {
    for (let next = (floor + squared / floor) / 2n; next < floor; next = (floor + squared / floor) / 2n) {
      floor = next;
    }
  }
  const midpoint = (2n * floor + 1n) ** 2n * base;
  const rounded = floor + (4n * numerator > midpoint || (4n * numerator === midpoint && floor % 2n === 1n) ? 1n : 0n);
  return displayPercent(rounded - percentScale);
}

export function sumDecimals(values) {
  const scale = values.reduce((largest, value) => Math.max(largest, value.split('.')[1]?.length ?? 0), 0);
  const total = values.reduce((sum, value) => {
    const [integer, fraction = ''] = value.split('.');
    return sum + BigInt(integer + fraction.padEnd(scale, '0'));
  }, 0n);
  const unsigned = (total < 0n ? -total : total).toString().padStart(scale + 1, '0');
  if (scale === 0) return (total < 0n ? '-' : '') + unsigned;
  const fraction = unsigned.slice(-scale).replace(/0+$/, '');
  return (total < 0n ? '-' : '') + unsigned.slice(0, -scale) + (fraction ? '.' + fraction : '');
}

export function percentage(part, whole) {
  const [left, right] = alignedIntegers(part, whole);
  const scaled = left * 10000n;
  const units = scaled / right;
  const half = (scaled % right) * 2n;
  const rounded = units + (half > right || (half === right && units % 2n === 1n) ? 1n : 0n);
  const display = rounded.toString().padStart(3, '0');
  return display.slice(0, -2) + '.' + display.slice(-2);
}
