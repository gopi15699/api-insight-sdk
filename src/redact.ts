/**
 * Hides secrets in a log before it is sent or stored.
 *
 * It runs inside the customer's app, so secrets never leave their server.
 */

export const HIDDEN = '[hidden]';

const MAX_DEPTH = 12;
const MAX_TEXT = 32_000;
const CUT = '…[cut]';
/** Characters kept per log. The backend refuses logs over 256 KB, which would lose them. */
const MAX_TOTAL = 150_000;
/** Remembered values per log, so a hostile request cannot make this slow. */
const MAX_KNOWN = 100;

/** Hidden when a field name contains one of these, ignoring case and `_`/`-`. */
const SECRET_PARTS = [
  'password', 'passwd', 'passphrase', 'passcode', 'pwd',
  'secret', 'token', 'apikey', 'accesskey', 'privatekey',
  'authorization', 'credential', 'cookie', 'sessionid', 'sessionkey',
  'creditcard', 'debitcard', 'cardnumber', 'cardno', 'accountnumber', 'routingnumber',
  'securitycode', 'verificationcode', 'aadhaar',
];

/** Hidden when one word of the field name is one of these: `loginOtp`, `card_cvv`. */
const SECRET_WORDS = new Set(['otp', 'totp', 'cvv', 'cvc', 'cvv2', 'ssn', 'jwt', 'iban']);

/** Hidden only when they are the whole field name. */
const SECRET_NAMES = new Set(['pass', 'pin', 'auth', 'sid', 'session', 'pan', 'csrf', 'xsrf']);

/** `{ path: 'password', value: '…' }`: fields that name another field, and those that hold its value. */
const LABEL_FIELDS = ['path', 'param', 'field', 'key', 'name', 'property', 'instancePath'];
const VALUE_FIELDS = new Set(['value', 'input', 'received', 'actual', 'data', 'rejectedvalue']);

/** "TokenExpiredError: jwt expired" and "token.js:12:5" are not secrets. */
const isErrorName = (name: string): boolean => /(error|exception|warning)$/i.test(name);
const isCodeLocation = (name: string, value: string): boolean =>
  /\.(?:[cm]?[jt]sx?|vue|svelte|json|html)$/i.test(name) && /^\d+(:\d+)?$/.test(value);

const squash = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

const TEXT_RULES: [RegExp, string | ((...groups: string[]) => string)][] = [
  [/-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g, HIDDEN],
  // JSON web tokens. The first part has a limit, or `-eyJ-eyJ…` would be read again from every start.
  [/\beyJ[\w-]{5,2000}\.[\w-]{5,}(?:\.[\w-]*)?/g, HIDDEN],
  // user:password@host
  [/\b([a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@]{0,200}):[^\s/]{1,200}@/gi, `$1:${HIDDEN}@`],
  // "Bearer abc123…", but not the words "Bearer authentication"
  [
    /\b(Bearer|Basic)\s+([\w.~+/=-]{8,})/gi,
    (all, scheme, value) => (/[\d=]/.test(value) || value.length >= 20 ? `${scheme} ${HIDDEN}` : all),
  ],
  // Keys with a well-known shape: Stripe, OpenAI, Anthropic, GitHub, GitLab, Slack, AWS, Google, npm, SendGrid, ours
  [
    /\b(?:sk[-_][\w-]{16,}|rk_(?:live|test)_\w{10,}|whsec_\w{10,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{15,}|xox[abeoprs]-[\w-]{10,}|A(?:KI|SI)A[A-Z0-9]{16}|AIza[\w-]{30,}|npm_\w{20,}|SG\.[\w-]{10,}\.[\w-]{10,}|aik_\w{10,})/g,
    HIDDEN,
  ],
  // Cookie: a=b; c=d
  [/\b((?:set-)?cookie\\?["']?\s*[:=]\s*)[^\r\n]+/gi, `$1${HIDDEN}`],
];

/** The `name=`, `"name":` or `name: ` before a value in text, also URL-encoded. Group 1 is the name. */
const PAIR_NAME =
  /([\w$.[\]-]{2,60})\\{0,8}["']?(?:%5D|%22){0,4}\s{0,5}(?:=>|[=:]|%3A|%3D)\s{0,5}(?:%22){0,4}/gi;
const PAIR_VALUE = /\\{1,8}"[^"]*"?|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[^\s,;&"'(){}<>]+/y;

/** 13 to 19 digits, maybe spaced, starting like a real card. */
const CARD = /(?<![\w.])[2-6]\d{3}(?:[ -]?\d){9,15}(?![\w])/g;

function passesCardCheck(text: string): boolean {
  const digits = text.replace(/\D/g, '');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

export interface Redactor {
  /** A copy of any JSON-like value with its secrets hidden. */
  value(input: unknown): unknown;
  /** Text with recognisable secrets, and any value given to `remember`, hidden. */
  text(input: string): string;
  /** A request path, with one-time tokens such as /reset/Xk3… hidden and ordinary ids kept. */
  path(input: string): string;
  /** Finds secret values in `source` so they are also hidden where they are repeated. */
  remember(source: unknown): void;
}

export function createRedactor(extraFields: readonly string[] = []): Redactor {
  const extra = new Set(extraFields.map(squash).filter(Boolean));
  const known = new Set<string>();
  let knownPattern: RegExp | undefined;

  const isSecretName = (name: string): boolean => {
    const flat = squash(name);
    if (extra.has(flat) || SECRET_NAMES.has(flat)) return true;
    if (SECRET_PARTS.some((part) => flat.includes(part))) return true;
    return name
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .some((word) => SECRET_WORDS.has(word));
  };

  /** Empty values stay visible: "the password was missing" is useful and safe. */
  const hide = (name: string, value: unknown): unknown => {
    if (value === undefined || value === null || value === '') return value;
    if (!extra.has(squash(name))) {
      if (typeof value === 'boolean') return value; // hasPassword: true
      if (typeof value === 'number' && /tokens$|tokens?(count|limit|used|usage)$/.test(squash(name))) return value; // max_tokens: 100
    }
    return HIDDEN;
  };

  /** For `{ path: ['user', 'password'], value }`, does the label name a secret? */
  const labelsSecret = (source: Record<string, unknown>): boolean =>
    LABEL_FIELDS.some((field) => {
      const label = source[field];
      const last = Array.isArray(label) ? label[label.length - 1] : label;
      return typeof last === 'string' && last.length <= 100 && !isErrorName(last) && isSecretName(last.split(/[./]/).pop() as string);
    });

  const hidePairs = (input: string): string => {
    let out = '';
    let done = 0;
    // Only the value of a secret name is stepped over. In `url=/cb?token=x` the
    // value of `url` has to be read too.
    for (const match of input.matchAll(PAIR_NAME)) {
      const start = match.index + match[0].length;
      if (match.index < done || !isSecretName(match[1]) || isErrorName(match[1])) continue;
      PAIR_VALUE.lastIndex = start;
      const value = PAIR_VALUE.exec(input)?.[0];
      if (!value || value.startsWith(HIDDEN) || /^(null|undefined|true|false)$/.test(value)) continue;
      if (isCodeLocation(match[1], value)) continue;
      out += input.slice(done, start) + HIDDEN;
      done = start + value.length;
    }
    return out + input.slice(done);
  };

  const text = (input: string): string => {
    let out = input.length > MAX_TEXT ? input.slice(0, MAX_TEXT) : input;
    if (known.size > 0) {
      if (!knownPattern) {
        const parts = [...known]
          .sort((a, b) => b.length - a.length)
          .map((v) => {
            const safe = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            // Short values only as whole words, so "test" does not eat "latest".
            return v.length < 6 ? `(?<!\\w)${safe}(?!\\w)` : safe;
          });
        knownPattern = new RegExp(parts.join('|'), 'g');
      }
      out = out.replace(knownPattern, HIDDEN);
    }
    for (const [pattern, replacement] of TEXT_RULES) out = out.replace(pattern, replacement as string);
    out = hidePairs(out);
    out = out.replace(CARD, (all) => (passesCardCheck(all) ? HIDDEN : all));
    // Drop a little more, so half a secret cannot survive at the edge.
    return input.length > MAX_TEXT ? out.slice(0, -1_000) + CUT : out;
  };

  const path = (input: string): string =>
    text(
      input
        .split('/')
        .map((part, i, parts) => {
          const afterSecretName = i > 0 && isSecretName(parts[i - 1]) && part.length >= 6 && /\d/.test(part);
          const random =
            /^[\w~.-]{20,}$/.test(part) &&
            /\d/.test(part) &&
            ((/[a-z]/.test(part) && /[A-Z]/.test(part)) || /^[0-9a-f]{32,}$/i.test(part));
          return (afterSecretName || random) && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(part) ? HIDDEN : part;
        })
        .join('/')
    );

  let left = MAX_TOTAL;
  const walk = (input: unknown, depth: number, seen: Set<object>): unknown => {
    if (left <= 0) return CUT;
    left -= 8;
    if (typeof input === 'string') {
      const out = text(input);
      left -= out.length;
      return out;
    }
    if (typeof input === 'number') return Number.isSafeInteger(input) && text(String(input)) === HIDDEN ? HIDDEN : input;
    if (typeof input === 'bigint') return text(String(input));
    if (input === null || typeof input !== 'object') return input;
    // Raw bytes can hold anything, and nobody can read them in a dashboard.
    if (ArrayBuffer.isView(input) || input instanceof ArrayBuffer) return `[${input.byteLength} bytes]`;
    if (depth >= MAX_DEPTH) return '[too deep]';
    if (seen.has(input)) return '[circular]';

    seen.add(input);
    try {
      const toJSON = (input as { toJSON?: unknown }).toJSON;
      if (typeof toJSON === 'function') return walk(toJSON.call(input), depth + 1, seen);
      if (Array.isArray(input)) {
        const list: unknown[] = [];
        for (const item of input) {
          list.push(walk(item, depth + 1, seen));
          if (left <= 0) break;
        }
        return list;
      }

      const source = input as Record<string, unknown>;
      const named = labelsSecret(source);
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(source)) {
        if (key === '__proto__') continue;
        const secret = isSecretName(key) || (named && VALUE_FIELDS.has(squash(key)));
        const value = secret ? hide(key, source[key]) : source[key];
        const safeKey = text(key);
        left -= safeKey.length;
        out[safeKey] = value === HIDDEN ? HIDDEN : walk(value, depth + 1, seen);
        if (left <= 0) break;
      }
      return out;
    } finally {
      seen.delete(input);
    }
  };

  const collect = (source: unknown, secret: boolean, depth: number): void => {
    if (source === null || source === undefined || depth >= MAX_DEPTH || known.size >= MAX_KNOWN) return;
    if (typeof source === 'object') {
      if (ArrayBuffer.isView(source)) return;
      for (const [key, value] of Object.entries(source)) {
        collect(value, secret || (!Array.isArray(source) && isSecretName(key) && hide(key, value) === HIDDEN), depth + 1);
      }
    } else if (secret && typeof source !== 'boolean') {
      const value = String(source);
      if (value.length >= 4 && value.length <= 4_000 && !/^(null|true|false|undefined)$/i.test(value)) known.add(value);
    }
  };

  return {
    value: (input) => {
      left = MAX_TOTAL;
      return walk(input, 0, new Set());
    },
    text,
    path,
    remember: (source) => {
      collect(source, false, 0);
      knownPattern = undefined;
    },
  };
}
