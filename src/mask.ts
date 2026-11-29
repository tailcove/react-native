import type { LogContext } from './types.js';

/**
 * Secret masking, run on every line before it is queued, so a password or an API key never leaves the app. The same
 * rules and placeholders as the Tailcove server and the other clients:
 *
 * - in the context, a key that names a secret (`password`, `api_key`, `Authorization`, `cookies`, …) loses its whole
 *   value, unless the value is null or a boolean (`has_password: true` says nothing secret);
 * - in the message and every other string, credentials known by their shape (JWTs, AWS key ids, Stripe, GitHub, Slack
 *   and Google keys, private key blocks) become `[key]`, and the value after a secret key name (`password=…`,
 *   `"token": "…"`, `Authorization: Bearer …`) becomes `[redacted]`.
 *
 * Every scan is hand-written and makes one pass over the text, so no input can make it slow, and a text that holds none
 * of the hint words is returned as it is after a few substring checks.
 */

export const REDACTED = '[redacted]';
export const KEY = '[key]';

const MAX_KEY = 64;
const MAX_SECRET = 512;
const MAX_RUN = 4096;
const MAX_PEM = 16_384;
const MAX_DEPTH = 32;

/** A key that names a secret holds one of these (case aside); a text with none of them has nothing for the value scan. */
const SECRET_HINTS = [
    'pass',
    'pwd',
    'secret',
    'token',
    'key',
    'auth',
    'cookie',
    'jwt',
    'session',
    'credential',
    'dsn',
    'connection',
    'signature',
];

/** Every credential shape starts with one of these; a text with none of them has nothing for the shape scan. */
const KEY_HINTS = [
    'eyJ',
    'AKIA',
    'ASIA',
    'AGPA',
    'AIDA',
    'AROA',
    'ANPA',
    'ANVA',
    'AIPA',
    'AIza',
    'sk_live_',
    'sk_test_',
    'rk_live_',
    'rk_test_',
    'whsec_',
    'ghp_',
    'gho_',
    'ghu_',
    'ghs_',
    'ghr_',
    'github_pat_',
    'xox',
    '-----BEGIN ',
];

/** Key names (lower case, without - _ . and spaces) that hold a secret whole. */
const SECRET_KEYS = new Set([
    'pwd',
    'pass',
    'passphrase',
    'auth',
    'cookies',
    'setcookie',
    'jwt',
    'credentials',
    'credential',
    'dsn',
    'connectionstring',
]);

/** Key names ending in one of these hold a secret: `db_password`, `x-api-key`, `csrf_token`, `aws_secret_access_key`. */
const SECRET_SUFFIXES = [
    'password',
    'passwd',
    'secret',
    'token',
    'apikey',
    'privatekey',
    'secretkey',
    'accesskey',
    'secretaccesskey',
    'authorization',
    'cookie',
    'signature',
];

/** Headers that carry a credential, whose value is taken after a bare `Name: `. */
const CREDENTIAL_HEADERS = new Set([
    'authorization',
    'proxyauthorization',
    'cookie',
    'setcookie',
    'xapikey',
    'apikey',
    'xauthtoken',
]);

const AWS_PREFIXES = new Set(['AKIA', 'ASIA', 'AGPA', 'AIDA', 'AROA', 'ANPA', 'ANVA', 'AIPA']);

const PREFIXED_KEYS: ReadonlyArray<readonly [string, number]> = [
    ['sk_live_', 10],
    ['sk_test_', 10],
    ['rk_live_', 10],
    ['rk_test_', 10],
    ['whsec_', 20],
    ['ghp_', 30],
    ['gho_', 30],
    ['ghu_', 30],
    ['ghs_', 30],
    ['ghr_', 30],
];

const ALNUM = /^[A-Za-z0-9]+$/;
const UPPER_OR_DIGIT = /^[A-Z0-9]+$/;
const SEPARATORS = /[-_. ]/g;

/** Lower case, without `-`, `_`, `.` and spaces: how key names are compared. */
export function normalizeKey(key: string): string {
    return key.toLowerCase().replace(SEPARATORS, '');
}

/** The app's own extra secret key names, normalized for isSecretKey(). */
export function secretKeySet(keys: readonly string[] | undefined): ReadonlySet<string> {
    const set = new Set<string>();

    for (const key of keys ?? []) {
        if (typeof key === 'string') {
            const name = normalizeKey(key);

            if (name !== '') {
                set.add(name);
            }
        }
    }

    return set;
}

/**
 * Whether a key names a secret: compared without case, `-`, `_`, `.` or spaces, against whole names and endings, so
 * `DB_PASSWORD`, `x-api-key`, `aws.secret_access_key` and `Set-Cookie` count and `max_tokens`, `token_count` or
 * `password_changed_at` do not. `extra` holds the app's own names, matched whole.
 */
export function isSecretKey(key: string, extra: ReadonlySet<string> = EMPTY): boolean {
    if (key === '' || key.length > MAX_KEY) {
        return false;
    }

    const name = normalizeKey(key);

    if (SECRET_KEYS.has(name) || extra.has(name)) {
        return true;
    }

    for (const suffix of SECRET_SUFFIXES) {
        if (name.endsWith(suffix)) {
            return true;
        }
    }

    return false;
}

const EMPTY: ReadonlySet<string> = new Set();

/** The message, or any string in the context: credential shapes first, then values after secret key names. */
export function maskText(text: string, extra: ReadonlySet<string> = EMPTY): string {
    if (text === '') {
        return text;
    }

    return secrets(keys(text), extra);
}

/**
 * A masked copy of a context: a secret key's value (anything but null, undefined or a boolean) becomes `[redacted]`,
 * and every other string goes through maskText(). The caller's objects are never changed. Objects nested deeper than
 * 32 levels are left as they are.
 */
export function maskContext(context: LogContext, extra: ReadonlySet<string> = EMPTY): LogContext {
    return walkObject(context, extra, 1);
}

function walkObject(node: Record<string, unknown>, extra: ReadonlySet<string>, depth: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};

    for (const key of Object.keys(node)) {
        const value = node[key];

        if (value !== null && value !== undefined && typeof value !== 'boolean' && isSecretKey(key, extra)) {
            out[key] = REDACTED;
        } else {
            out[key] = walkValue(value, extra, depth);
        }
    }

    return out;
}

function walkValue(value: unknown, extra: ReadonlySet<string>, depth: number): unknown {
    if (value !== null && typeof value === 'object' && depth < MAX_DEPTH) {
        // What JSON.stringify will send: a Date becomes its ISO string, any toJSON() its result (called once, as there).
        const json = (value as { toJSON?: unknown }).toJSON;

        if (typeof json === 'function') {
            value = (json as () => unknown).call(value);
        }
    }

    if (typeof value === 'string') {
        return maskText(value, extra);
    }

    if (value === null || typeof value !== 'object' || depth >= MAX_DEPTH) {
        return value;
    }

    if (Array.isArray(value)) {
        return value.map((item: unknown) => walkValue(item, extra, depth + 1));
    }

    return walkObject(value as Record<string, unknown>, extra, depth + 1);
}

function isWordChar(code: number): boolean {
    return (
        (code >= 97 && code <= 122) || // a-z
        (code >= 65 && code <= 90) || // A-Z
        (code >= 48 && code <= 57) || // 0-9
        code === 95 || // _
        code === 46 || // .
        code === 45 // -
    );
}

function containsAny(text: string, needles: readonly string[]): boolean {
    for (const needle of needles) {
        if (text.includes(needle)) {
            return true;
        }
    }

    return false;
}

/**
 * `key=value`, `"key": "value"` and `Authorization: value` where the key names a secret. One pass: each word is read
 * once, and a value once.
 */
function secrets(text: string, extra: ReadonlySet<string>): string {
    if (!containsAny(text.toLowerCase(), SECRET_HINTS) && (extra.size === 0 || !containsExtra(text, extra))) {
        return text;
    }

    const length = text.length;
    const parts: string[] = [];
    let offset = 0;
    let i = 0;

    while (i < length) {
        while (i < length && !isWordChar(text.charCodeAt(i))) {
            i++;
        }

        if (i >= length) {
            break;
        }

        const start = i;

        while (i < length && isWordChar(text.charCodeAt(i))) {
            i++;
        }

        // A run longer than any key name cannot be one; isSecretKey() says no without copying it.
        if (i - start > MAX_KEY) {
            continue;
        }

        const key = text.slice(start, i);

        if (!isSecretKey(key, extra)) {
            continue;
        }

        const before = start > 0 ? text[start - 1] : '';
        const keyQuoted = before === '"' || before === "'";
        let j = i;

        if (keyQuoted && j < length && text[j] === before) {
            j++;
        }

        while (j < length && text[j] === ' ') {
            j++;
        }

        if (j >= length || (text[j] !== '=' && text[j] !== ':')) {
            continue;
        }

        const colon = text[j] === ':';
        j++;

        while (j < length && text[j] === ' ') {
            j++;
        }

        const quote = j < length && (text[j] === '"' || text[j] === "'") ? text[j] : null;
        const header = CREDENTIAL_HEADERS.has(normalizeKey(key));

        // A colon in prose ("password: too short") is not a value; JSON, quoted values and credential headers are.
        if (colon && !keyQuoted && quote === null && !header) {
            continue;
        }

        const valueStart = quote === null ? j : j + 1;
        let valueEnd = valueStart;

        // Already masked (by an earlier pass, or before it reached here): left exactly as it is, so masking twice changes
        // nothing.
        const placeholder = text.startsWith(REDACTED, valueStart) ? REDACTED : text.startsWith(KEY, valueStart) ? KEY : null;

        if (placeholder !== null) {
            i = Math.max(i, valueStart + placeholder.length);

            continue;
        }

        if (quote !== null) {
            while (valueEnd < length && valueEnd - valueStart < MAX_SECRET && text[valueEnd] !== quote) {
                valueEnd += text[valueEnd] === '\\' && valueEnd + 1 < length ? 2 : 1;
            }
        } else {
            // A header's scheme word ("Bearer abc", "Basic abc") goes with its credential.
            const stop = header ? ' \t\r\n,;&"\'' : ' \t\r\n,;&"\'}])';
            const scheme = text.slice(valueStart, valueStart + 7).toLowerCase();

            if (header && scheme.startsWith('bearer ')) {
                valueEnd += 7;
            } else if (header && scheme.startsWith('basic ')) {
                valueEnd += 6;
            }

            while (valueEnd < length && valueEnd - valueStart < MAX_SECRET && !stop.includes(text[valueEnd])) {
                valueEnd++;
            }
        }

        valueEnd = Math.min(valueEnd, length);

        if (valueEnd > valueStart) {
            parts.push(text.slice(offset, valueStart), REDACTED);
            offset = valueEnd;
        }

        i = Math.max(i, valueEnd);
    }

    if (parts.length === 0) {
        return text;
    }

    parts.push(text.slice(offset));

    return parts.join('');
}

/** Whether the text holds one of the app's own key names (they need not hold any of the built-in hints). */
function containsExtra(text: string, extra: ReadonlySet<string>): boolean {
    // The names are normalized, so the text is compared the same way: one pass to build it, one search per name.
    const normalized = normalizeKey(text);

    for (const name of extra) {
        if (normalized.includes(name)) {
            return true;
        }
    }

    return false;
}

/** Credentials known by their shape, and private key blocks. */
function keys(text: string): string {
    if (!containsAny(text, KEY_HINTS)) {
        return text;
    }

    text = pemBlocks(text);

    const length = text.length;
    const parts: string[] = [];
    let offset = 0;
    let i = 0;

    while (i < length) {
        while (i < length && !isWordChar(text.charCodeAt(i))) {
            i++;
        }

        if (i >= length) {
            break;
        }

        const start = i;

        while (i < length && isWordChar(text.charCodeAt(i))) {
            i++;
        }

        let end = i;

        // A full stop or a dash that ends a sentence is not part of the key.
        while (end > start && (text[end - 1] === '.' || text[end - 1] === '-')) {
            end--;
        }

        // An unsigned JWT ends in its own dot (an empty signature): give it back.
        if (end < i && text[end] === '.' && text.startsWith('eyJ', start) && countDots(text, start, end) === 1) {
            end++;
        }

        if (end - start <= MAX_RUN && isKnownKey(text.slice(start, end))) {
            parts.push(text.slice(offset, start), KEY);
            offset = end;
        }
    }

    if (parts.length === 0) {
        return text;
    }

    parts.push(text.slice(offset));

    return parts.join('');
}

function countDots(text: string, start: number, end: number): number {
    let dots = 0;

    for (let k = start; k < end; k++) {
        if (text.charCodeAt(k) === 46) {
            dots++;
        }
    }

    return dots;
}

/** Letters, digits, `-` and `_`, with at least one letter or digit. */
function isBase64Url(part: string): boolean {
    let alnum = false;

    for (let k = 0; k < part.length; k++) {
        const code = part.charCodeAt(k);

        if ((code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57)) {
            alnum = true;
        } else if (code !== 45 && code !== 95) {
            return false;
        }
    }

    return alnum;
}

function isKnownKey(run: string): boolean {
    const length = run.length;

    if (length < 16) {
        return false;
    }

    // A JWT: three base64url parts, the first two at least 10 long, the header starting `eyJ` ({").
    if (run.startsWith('eyJ')) {
        const jwt = run.split('.');

        return (
            jwt.length === 3 &&
            jwt[0].length >= 10 &&
            jwt[1].length >= 10 &&
            isBase64Url(jwt[0]) &&
            isBase64Url(jwt[1]) &&
            (jwt[2] === '' || isBase64Url(jwt[2]))
        );
    }

    // An AWS access key id: a four-letter kind and 16 upper-case letters or digits.
    if (length === 20 && AWS_PREFIXES.has(run.slice(0, 4))) {
        return UPPER_OR_DIGIT.test(run.slice(4));
    }

    // A Google API key: AIza and 35 more.
    if (length === 39 && run.startsWith('AIza')) {
        return isBase64Url(run.slice(4));
    }

    for (const [prefix, minimum] of PREFIXED_KEYS) {
        if (run.startsWith(prefix)) {
            const rest = run.slice(prefix.length);

            return rest.length >= minimum && ALNUM.test(rest);
        }
    }

    if (run.startsWith('github_pat_')) {
        const rest = run.slice(11);

        return rest.length >= 40 && ALNUM.test(rest.replace(/_/g, ''));
    }

    // A Slack token: xoxb-, xoxp-, xoxa-, xoxr-, xoxs-.
    if (run.startsWith('xox') && 'bpars'.includes(run[3]) && run[4] === '-') {
        return ALNUM.test(run.slice(5).replace(/-/g, ''));
    }

    return false;
}

/** `-----BEGIN … PRIVATE KEY-----` up to its END line (or up to 16 KiB when it has none) becomes `[key]`. */
function pemBlocks(text: string): string {
    if (!text.includes('-----BEGIN ')) {
        return text;
    }

    const length = text.length;
    const parts: string[] = [];
    let offset = 0;

    // The next `-----` and `-----END ` at or after a position, searched again only once the scan has passed them: a
    // fresh search each round would make a text of repeated headers quadratic. Every position asked for only grows.
    let dash = -2;
    let endMark = -2;
    const nextDash = (from: number): number => {
        if (dash !== -1 && dash < from) {
            dash = text.indexOf('-----', from);
        }

        return dash;
    };
    const nextEnd = (from: number): number => {
        if (endMark !== -1 && endMark < from) {
            endMark = text.indexOf('-----END ', from);
        }

        return endMark;
    };

    let begin = text.indexOf('-----BEGIN ', offset);

    while (begin !== -1) {
        const headerFrom = begin + 11;
        const header = nextDash(headerFrom);
        const headerEnd = header !== -1 && header + 5 <= headerFrom + 80 ? header : -1;

        if (headerEnd === -1 || !text.slice(begin, headerEnd).endsWith('PRIVATE KEY')) {
            parts.push(text.slice(offset, headerFrom));
            offset = headerFrom;
            begin = text.indexOf('-----BEGIN ', offset);

            continue;
        }

        const bodyFrom = headerEnd + 5;
        const windowEnd = Math.min(length, bodyFrom + MAX_PEM);
        const endAt = nextEnd(bodyFrom);
        let stop = windowEnd;

        if (endAt !== -1 && endAt + 9 <= windowEnd) {
            const close = nextDash(endAt + 9);

            if (close !== -1 && close + 5 <= windowEnd) {
                stop = close + 5;
            }
        }

        parts.push(text.slice(offset, begin), KEY);
        offset = stop;
        begin = text.indexOf('-----BEGIN ', offset);
    }

    if (parts.length === 0) {
        return text;
    }

    parts.push(text.slice(offset));

    return parts.join('');
}
