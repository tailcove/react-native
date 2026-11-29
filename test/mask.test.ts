import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSecretKey, maskContext, maskText, secretKeySet } from '../src/mask.js';
import type { TailcoveOptions } from '../src/index.js';
import { client, fakeFetch, linesOf } from './helpers.js';

/** The cases every Tailcove client must pass, word for word. */
const secretVectors: Array<[string, string]> = [
    ['GET /reset?email=a&token=abc123&x=1', 'GET /reset?email=a&token=[redacted]&x=1'],
    ['level=info db_password=hunter2 user=ada', 'level=info db_password=[redacted] user=ada'],
    ['{"user":"ada","password":"hunter 2","ok":true}', '{"user":"ada","password":"[redacted]","ok":true}'],
    ['{"api_key": 12345, "n": 1}', '{"api_key": [redacted], "n": 1}'],
    ['{"secret":"a\\"b","n":1}', '{"secret":"[redacted]","n":1}'],
    ['Authorization: Bearer abc.def', 'Authorization: [redacted]'],
    ['Cookie: session=abc; theme=dark', 'Cookie: [redacted]; theme=dark'],
    ['X-Api-Key: k_123', 'X-Api-Key: [redacted]'],
    ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG', 'AWS_SECRET_ACCESS_KEY=[redacted]'],
    ['password: too short', 'password: too short'],
    ['max_tokens=300 token_count=12', 'max_tokens=300 token_count=12'],
    ['notpassword=1 xpassword', 'notpassword=[redacted] xpassword'],
];

const keyVectors: Array<[string, string]> = [
    ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJl.', 'jwt [key].'],
    ['eyJhbGciOiJub25lIn0.eyJzdWIiOiIxMjM0NSJ9.', '[key]'],
    ['key AKIAIOSFODNN7EXAMPLE used', 'key [key] used'],
    ['sk_live_51Hx2abcDEF123ghiJKL and whsec_abcdefghij1234567890XYZ', '[key] and [key]'],
    ['ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789', '[key]'],
    ['github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ', '[key]'],
    ['xoxb-1234567890-abcdefghij', '[key]'],
    ['AIzaSyA1234567890abcdefghijklmnopqrstuv', '[key]'],
    ['k=-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nIBAAK\n-----END RSA PRIVATE KEY----- done', 'k=[key] done'],
    ['-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----', '-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----'],
    ['pk_live_51Hx2abcDEF123ghiJKL', 'pk_live_51Hx2abcDEF123ghiJKL'],
    ['eyJ is not a token, AKIA too short, sk_live_x', 'eyJ is not a token, AKIA too short, sk_live_x'],
];

const contextVector = {
    message: 'GET /login?token=abc123',
    context: {
        request: {
            headers: { Authorization: 'Bearer abc', Accept: 'json' },
            cookies: { sid: 'x', theme: 'dark' },
        },
        user: { id: 7, DB_PASSWORD: 1234, has_password: true, api_key: null },
        note: 'key sk_live_51Hx2abcDEF123ghiJKL here',
        max_tokens: 300,
    },
    expectedMessage: 'GET /login?token=[redacted]',
    expectedContext: {
        request: { headers: { Authorization: '[redacted]', Accept: 'json' }, cookies: '[redacted]' },
        user: { id: 7, DB_PASSWORD: '[redacted]', has_password: true, api_key: null },
        note: 'key [key] here',
        max_tokens: 300,
    },
};

describe('isSecretKey', () => {
    it.each([
        'DB_PASSWORD',
        'x-api-key',
        'apiKey',
        'aws.secret_access_key',
        'Set-Cookie',
        'csrf_token',
        'client_secret',
        'privateKey',
        'pwd',
        'cookies',
    ])('treats %s as secret', (key) => {
        expect(isSecretKey(key)).toBe(true);
    });

    it.each([
        'max_tokens',
        'token_count',
        'password_changed_at',
        'user',
        'secretary',
        'tokens',
        'has_password_reset',
        '',
        'session_id',
        'sessionId',
    ])(
        'leaves %s alone',
        (key) => {
            expect(isSecretKey(key)).toBe(false);
        },
    );

    it('ignores names longer than 64 characters and matches extra names whole', () => {
        expect(isSecretKey('x'.repeat(57) + 'password')).toBe(false);
        expect(isSecretKey('Customer-SSN', secretKeySet(['customer_ssn']))).toBe(true);
        expect(isSecretKey('customer_ssn_hint', secretKeySet(['customer_ssn']))).toBe(false);
    });
});

describe('masking text', () => {
    it.each(secretVectors)('secrets: %j', (input, expected) => {
        expect(maskText(input)).toBe(expected);
    });

    it.each(keyVectors)('keys: %j', (input, expected) => {
        expect(maskText(input)).toBe(expected);
    });

    it.each([['GET /reset?token=[redacted]&x=1'], ['api_key=[key] next'], ['{"password":"[redacted]","n":1}']])(
        'leaves an already masked value as it is: %j',
        (input) => {
            expect(maskText(input)).toBe(input);
        },
    );

    it.each([...secretVectors, ...keyVectors])('masking twice changes nothing: %j', (input) => {
        const once = maskText(input);

        expect(maskText(once)).toBe(once);
    });

    it('masking the shared context case twice changes nothing', () => {
        const once = maskContext(contextVector.context);

        expect(maskText(maskText(contextVector.message))).toBe(maskText(contextVector.message));
        expect(maskContext(once)).toEqual(once);
    });

    it('returns a line with nothing to mask as the same string', () => {
        const line = 'GET /api/orders 200 in 12ms';

        expect(maskText(line)).toBe(line);
    });

    it('masks a private key block with no END line up to 16 KiB', () => {
        const text = '-----BEGIN PRIVATE KEY-----\n' + 'A'.repeat(20_000);

        expect(maskText(text)).toBe('[key]' + 'A'.repeat(20_000 - 16_384 + 1));
    });

    it('caps a value at 512 characters', () => {
        expect(maskText('password=' + 'a'.repeat(600))).toBe('password=[redacted]' + 'a'.repeat(88));
    });

    it('finishes hostile input in well under a second', () => {
        const hostile = [
            'password='.repeat(200_000 / 9),
            '"token": "'.repeat(200_000 / 10),
            'eyJ'.repeat(200_000 / 3),
            '-----BEGIN '.repeat(200_000 / 11),
            '-----BEGIN RSA PRIVATE KEY-----'.repeat(200_000 / 31),
            'Authorization: Bearer '.repeat(200_000 / 22),
            'a.'.repeat(100_000),
        ];

        for (const text of hostile) {
            const started = performance.now();
            maskText(text);
            maskContext({ [text.slice(0, 20)]: text, nested: [text] });

            expect(performance.now() - started).toBeLessThan(500);
        }
    });
});

describe('masking context', () => {
    it('passes the shared context case', () => {
        expect(maskText(contextVector.message)).toBe(contextVector.expectedMessage);
        expect(maskContext(contextVector.context)).toEqual(contextVector.expectedContext);
    });

    it('never changes the caller object', () => {
        const context = structuredClone(contextVector.context);

        maskContext(context);

        expect(context).toEqual(contextVector.context);
    });

    it('walks lists, masks strings in them, and replaces a secret key holding one', () => {
        expect(
            maskContext({
                tags: ['token=abc', 'plain', 3, null],
                tokens: ['a', 'b'],
                api_keys: ['a', 'b'],
                api_key: ['a', 'b'],
            }),
        ).toEqual({ tags: ['token=[redacted]', 'plain', 3, null], tokens: ['a', 'b'], api_keys: ['a', 'b'], api_key: '[redacted]' });
    });

    it('leaves levels deeper than 32 as they are', () => {
        const build = (depth: number): Record<string, unknown> => {
            let node: Record<string, unknown> = { password: 'deep' };

            for (let i = 1; i < depth; i++) {
                node = { next: node };
            }

            return node;
        };

        const valueAt = (node: unknown, depth: number): unknown => {
            let current = node as Record<string, unknown>;

            for (let i = 1; i < depth; i++) {
                current = current.next as Record<string, unknown>;
            }

            return current.password;
        };

        expect(valueAt(maskContext(build(32)), 32)).toBe('[redacted]');
        expect(valueAt(maskContext(build(33)), 33)).toBe('deep');
    });

    it('sends a Date as JSON would, and masks text inside objects that are not plain', () => {
        const at = new Date('2026-11-29T10:00:00Z');
        const error = Object.assign(new Error('boom'), { config: { headers: { Authorization: 'Bearer x' } } });

        expect(maskContext({ at, error })).toEqual({
            at: '2026-11-29T10:00:00.000Z',
            error: { config: { headers: { Authorization: '[redacted]' } } },
        });
    });
});

describe('the client', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('masks the shared context case before the line is queued, keeping its own fields', async () => {
        const { fn, calls } = fakeFetch(202);
        const tailcove = client({ fetch: fn });

        tailcove.info(contextVector.message, structuredClone(contextVector.context));
        await tailcove.flush();

        const [line] = linesOf(calls[0]);
        const context = line.context as Record<string, unknown>;

        expect(line.message).toBe(contextVector.expectedMessage);
        expect(context).toMatchObject(contextVector.expectedContext);
        expect(context.session_id).toMatch(/^[0-9a-f]{16}$/);
        expect(context.app).toEqual({ id: 'com.acme.shop' });
    });

    it('keeps a session_id the app passes in', async () => {
        const { fn, calls } = fakeFetch(202);
        const tailcove = client({ fetch: fn });

        tailcove.info('checkout', { session_id: 'abc123', sessionId: 'def456', cart: { session_id: 'ghi789' } });
        await tailcove.flush();

        expect(linesOf(calls[0])[0].context).toMatchObject({
            session_id: 'abc123',
            sessionId: 'def456',
            cart: { session_id: 'ghi789' },
        });
    });

    it('masks context set with setContext and init options too', async () => {
        const { fn, calls } = fakeFetch(202);
        const tailcove = client({ fetch: fn, context: { api_key: 'k1' } });

        tailcove.setContext({ auth: { user: 'ada' } });
        tailcove.info('hi');
        await tailcove.flush();

        expect(linesOf(calls[0])[0].context).toMatchObject({ api_key: '[redacted]', auth: '[redacted]' });
    });

    it('masks automatic captures: the error message, its context and the breadcrumbs', async () => {
        const { fn, calls } = fakeFetch(202);
        const tailcove = client({ fetch: fn });

        tailcove.info('signing in with password=hunter2');
        tailcove.addBreadcrumb('got eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJl back');
        tailcove.captureException(new Error('refresh failed: token=abc123'), { client_secret: 's' });
        await tailcove.flush();

        const line = linesOf(calls[0])[1];
        const context = line.context as { client_secret: string; breadcrumbs: Array<{ message: string }> };

        expect(line.message).toBe('refresh failed: token=[redacted]');
        expect(context.client_secret).toBe('[redacted]');
        expect(context.breadcrumbs.map((crumb) => crumb.message)).toEqual([
            'signing in with password=[redacted]',
            'got [key] back',
        ]);
        expect(JSON.stringify(line)).not.toContain('hunter2');
        expect(JSON.stringify(line)).not.toContain('abc123');
    });

    it('sends everything unchanged with maskSecrets: false', async () => {
        const { fn, calls } = fakeFetch(202);
        const tailcove = client({ fetch: fn, maskSecrets: false });

        tailcove.info(contextVector.message, structuredClone(contextVector.context));
        await tailcove.flush();

        const [line] = linesOf(calls[0]);

        expect(line.message).toBe(contextVector.message);
        expect(line.context).toMatchObject(contextVector.context);
    });

    it('masks the extra secretKeys, in the context and in the message', async () => {
        const { fn, calls } = fakeFetch(202);
        const tailcove = client({ fetch: fn, secretKeys: ['customer_ssn'] });

        tailcove.info('lookup customer_ssn=123-45-6789', { customer_ssn: '123-45-6789', customer: 'ada' });
        await tailcove.flush();

        const [line] = linesOf(calls[0]);

        expect(line.message).toBe('lookup customer_ssn=[redacted]');
        expect(line.context).toMatchObject({ customer_ssn: '[redacted]', customer: 'ada' });
    });

    it('runs beforeSend after masking, and sends what it returns', async () => {
        const { fn, calls } = fakeFetch(202);
        const seen: string[] = [];
        const tailcove = client({
            fetch: fn,
            beforeSend: (line) => {
                seen.push(line.message);

                return { ...line, message: line.message.toUpperCase(), context: { ...line.context, tagged: true } };
            },
        });

        tailcove.info('token=abc123 ok');
        await tailcove.flush();

        expect(seen).toEqual(['token=[redacted] ok']);
        expect(linesOf(calls[0])[0]).toMatchObject({ message: 'TOKEN=[REDACTED] OK', context: { tagged: true } });
    });

    it('drops a line when beforeSend returns null', async () => {
        const { fn, calls } = fakeFetch(202);
        const tailcove = client({ fetch: fn, beforeSend: (line) => (line.level === 'debug' ? null : line) });

        tailcove.debug('noise');
        tailcove.info('kept');
        await tailcove.flush();

        expect(calls).toHaveLength(1);
        expect(linesOf(calls[0]).map((line) => line.message)).toEqual(['kept']);
    });

    it('sends the masked line as it was when beforeSend throws or returns no line, and reports it', async () => {
        const { fn, calls } = fakeFetch(202);
        const onError = vi.fn();
        const hooks = [
            (line: { message: string }) => {
                line.message = 'changed before throwing';
                throw new Error('hook broke');
            },
            () => undefined,
        ];

        for (const hook of hooks) {
            const tailcove = client({
                fetch: fn,
                onError,
                beforeSend: hook as unknown as TailcoveOptions['beforeSend'],
            });

            expect(() => tailcove.info('password=hunter2')).not.toThrow();
            await tailcove.flush();
        }

        expect(calls).toHaveLength(2);
        expect(linesOf(calls[0])[0].message).toBe('password=[redacted]');
        expect(linesOf(calls[1])[0].message).toBe('password=[redacted]');
        expect(onError).toHaveBeenCalledTimes(2);
        expect((onError.mock.calls[0][0] as Error).message).toBe('hook broke');
    });

    it('sends a placeholder instead of the line when masking itself fails', async () => {
        const { fn, calls } = fakeFetch(202);
        const onError = vi.fn();
        const tailcove = client({ fetch: fn, onError });
        const hostile = {
            get password_hint(): string {
                throw new Error('getter broke');
            },
        };

        tailcove.info('token=abc123', { secret_stuff: 'x', hostile });
        await tailcove.flush();

        const [line] = linesOf(calls[0]);
        const context = line.context as Record<string, unknown>;

        expect(line.message).toBe('[redacted: masking failed]');
        expect(context.hostile).toBeUndefined();
        expect(context.secret_stuff).toBeUndefined();
        expect(typeof context.session_id).toBe('string');
        expect(onError).toHaveBeenCalledOnce();
    });
});
