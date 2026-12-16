// @ts-check
'use strict';

// Seeded property tests: random params, response bodies and failure values
// against the client, with node-fetch stubbed (no network).
//
// FUZZ_SEED=<n> replays a run; FUZZ_ITERATIONS=<n> runs longer, for example
//   FUZZ_ITERATIONS=200000 yarn test --grep Properties

const should = require('should');

// client.test.js loads the client with its own node-fetch stub. Load a fresh
// copy here, bound to this file's stub, so the files stay independent.
const realFetch = require('node-fetch');
const { Response, FetchError, AbortError } = realFetch;

/** @type {(url: string, options?: any) => Promise<any>} */
let fetchImpl;
/** @type {string[]} */
const urls = [];

/** @param {string} url @param {any} [options] */
function fetchStub(url, options) {
  urls.push(url);
  return fetchImpl(url, options);
}
Object.assign(fetchStub, realFetch);
const nodeFetchPath = require.resolve('node-fetch');
const clientPath = require.resolve('..');
const previousFetch = require.cache[nodeFetchPath];
const previousClient = require.cache[clientPath];
require.cache[nodeFetchPath] = /** @type {any} */ ({
  id: nodeFetchPath,
  filename: nodeFetchPath,
  loaded: true,
  exports: fetchStub
});
delete require.cache[clientPath];
const RandomUser = require('..');
// Restore the cache for anything loaded later.
require.cache[nodeFetchPath] = previousFetch;
if (previousClient) {
  require.cache[clientPath] = previousClient;
} else {
  delete require.cache[clientPath];
}

const BASE_URL = 'https://randomuser.me/api/';
const SEED = Number(process.env.FUZZ_SEED ?? Date.now() % 2 ** 31);
const ITERATIONS = Number(process.env.FUZZ_ITERATIONS ?? 300);
const CODES = ['ABORT_ERROR', 'HTTP_ERROR', 'API_ERROR', 'PARSE_ERROR', 'PARAMS_ERROR', 'NETWORK_ERROR'];

/** mulberry32: small, fast and seedable. @param {number} seed */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param {() => number} rand */
function gen(rand) {
  const int = (/** @type {number} */ lo, /** @type {number} */ hi) => lo + Math.floor(rand() * (hi - lo + 1));
  /** @template T @param {T[]} items @returns {T} */
  const pick = (items) => items[int(0, items.length - 1)];

  // Characters that matter in a query string, plus BOMs, lone surrogates and astral chars.
  const ALPHABET = [
    'a',
    'Z',
    '0',
    ' ',
    '&',
    '=',
    '?',
    '#',
    '%',
    '+',
    ',',
    '/',
    '\n',
    'é',
    '﻿',
    '\ud800',
    '\udfff',
    '\u{1f600}',
    '"',
    '\\'
  ];
  const str = () => {
    let s = '';
    for (let i = int(0, 8); i > 0; i--) {
      s += rand() < 0.5 ? pick(ALPHABET) : String.fromCharCode(int(0, 0xffff));
    }
    return s;
  };
  const num = () =>
    pick([0, -0, 1, -1, 5000, 1.5, 1e21, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, int(-1e6, 1e6)]);
  const scalar = () => pick([str, num, () => rand() < 0.5, () => null, () => undefined])();

  /** @param {number} depth @returns {unknown} */
  const json = (depth) => {
    if (depth <= 0 || rand() < 0.4) {
      return pick([str, () => int(-1000, 1000), () => rand() < 0.5, () => null])();
    }
    if (rand() < 0.5) {
      return Array.from({ length: int(0, 3) }, () => json(depth - 1));
    }
    /** @type {Record<string, unknown>} */
    const o = {};
    for (let i = int(0, 3); i > 0; i--) {
      o[pick(['results', 'error', 'info', 'name', str()])] = json(depth - 1);
    }
    return o;
  };

  return { int, pick, str, num, scalar, json };
}

/**
 * Runs `property(g, i)` ITERATIONS times with one seeded generator, naming the
 * seed and iteration on failure.
 * @param {(g: ReturnType<typeof gen>, i: number) => Promise<void> | void} property
 */
async function forAll(property) {
  const g = gen(prng(SEED));
  for (let i = 0; i < ITERATIONS; i++) {
    try {
      await property(g, i);
    } catch (error) {
      console.log(`      failed at FUZZ_SEED=${SEED}, iteration ${i}`);
      throw error;
    }
  }
}

/** @param {Promise<unknown>} promise */
async function settle(promise) {
  try {
    return { value: await promise };
  } catch (error) {
    return { error: /** @type {any} */ (error) };
  }
}

/** UTF-8 decode as node-fetch's `text()` does, then drop one leading BOM as WHATWG fetch does. */
function decode(/** @type {string | Buffer} */ body) {
  const text = Buffer.isBuffer(body) ? body.toString('utf8') : body;
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** @param {string} text */
function tryParse(text) {
  try {
    return { ok: true, json: JSON.parse(text) };
  } catch {
    return { ok: false, json: undefined };
  }
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Throwing values, odd errors and node-fetch's own errors, as fetch or text() might reject with them. */
function failureValue(/** @type {ReturnType<typeof gen>} */ g) {
  const readOnlyCode = () => {
    const e = new Error('read-only code');
    Object.defineProperty(e, 'code', { value: g.pick([undefined, '', 'EPIPE']), writable: false });
    return e;
  };
  const coded = (/** @type {string} */ code) => Object.assign(new Error(`failed with ${code}`), { code });
  return g.pick([
    () => g.str(),
    () => g.num(),
    () => undefined,
    () => null,
    () => Symbol('nope'),
    () => 10n,
    () => ({ message: 'plain object' }),
    () => Object.create(null),
    () => ({
      toString() {
        throw new Error('toString throws');
      }
    }),
    () => new Error(g.str()),
    () => new TypeError('type'),
    () => coded(g.pick(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'])),
    () => Object.freeze(coded('ECONNREFUSED')),
    () => Object.preventExtensions(new Error('sealed')),
    () => Object.freeze(Object.assign(new Error('frozen abort'), { name: 'AbortError' })),
    readOnlyCode,
    () => new DOMException('dom', g.pick(['AbortError', 'TimeoutError', 'NetworkError', 'DataCloneError'])),
    () => new AbortError('The user aborted a request.'),
    () => new FetchError('request failed', 'system', /** @type {any} */ (coded('ECONNRESET')))
  ])();
}

describe('Properties (seeded fuzz)', function () {
  this.timeout(Math.max(10000, ITERATIONS * 50));

  /** @type {any} */
  let client;
  /** @type {typeof console.error} */
  let originalConsoleError;

  before(() => {
    console.log(`      FUZZ_SEED=${SEED} FUZZ_ITERATIONS=${ITERATIONS}`);
  });

  beforeEach(() => {
    client = new RandomUser();
    urls.length = 0;
    originalConsoleError = console.error;
    console.error = () => {};
  });

  afterEach(() => {
    console.error = originalConsoleError;
  });

  it('builds a randomuser.me URL whose query round-trips every non-null param', () =>
    forAll(async (g) => {
      /** @type {Record<string, unknown>} */
      const params = {};
      for (let i = g.int(0, 5); i > 0; i--) {
        params[g.pick([g.str(), 'results', 'nat', 'inc', 'seed', '__proto__', '0'])] =
          g.int(0, 3) === 0 ? Array.from({ length: g.int(0, 4) }, g.scalar) : g.scalar();
      }
      fetchImpl = async () => new Response('{"results":[]}');
      urls.length = 0;
      (await client.getUsersAsync(params)).should.eql([]);

      urls.should.have.length(1);
      const url = new URL(urls[0]);
      (url.origin + url.pathname).should.equal(BASE_URL);
      url.hash.should.equal('');

      /** @type {[string, string][]} */
      const expected = [];
      for (const [key, value] of Object.entries(params)) {
        if (Array.isArray(value)) {
          const items = value.filter((v) => v !== null && v !== undefined).map(String);
          if (items.length > 0) {
            expected.push([key.toWellFormed(), items.join(',').toWellFormed()]);
          }
        } else if (value !== null && value !== undefined) {
          expected.push([key.toWellFormed(), String(value).toWellFormed()]);
        }
      }
      [...url.searchParams].should.eql(expected);
    }));

  it('resolves only a 2xx JSON object with array results and no error key; otherwise rejects with a code', () =>
    forAll(async (g) => {
      const status = g.pick([200, 200, 200, 201, 204, 299, 301, 400, 404, 429, 500, 503, g.int(200, 599)]);
      const results = Array.from({ length: g.int(0, 3) }, () => g.json(2));
      const valid = JSON.stringify({ results, info: { seed: g.str() } });
      /** @type {string | Buffer} */
      const body = g.pick([
        () => valid,
        () => '﻿' + valid,
        () => valid.slice(0, g.int(0, valid.length)),
        () => JSON.stringify(g.json(3)),
        () => '﻿' + JSON.stringify(g.json(3)),
        () => JSON.stringify({ error: g.pick([g.str(), '', null, 42]) }),
        () => '﻿' + JSON.stringify({ error: 'Too many requests' }),
        () => JSON.stringify({ results, error: null }),
        () => g.str(),
        () => Buffer.from(Array.from({ length: g.int(0, 32) }, () => g.int(0, 255)))
      ])();
      fetchImpl = async () => new Response(body, { status });

      const outcome = await settle(client.getUsersAsync());
      const parsed = tryParse(decode(body));

      if (status < 200 || status > 299) {
        should.exist(outcome.error);
        outcome.error.code.should.equal('HTTP_ERROR');
        outcome.error.status.should.equal(status);
        if (parsed.ok && isObject(parsed.json) && typeof parsed.json.error === 'string' && parsed.json.error) {
          outcome.error.message.should.equal(parsed.json.error);
        } else {
          outcome.error.message.should.match(new RegExp(`status ${status}`));
        }
        return;
      }

      if (!parsed.ok) {
        should.exist(outcome.error, 'invalid JSON resolved');
        outcome.error.code.should.equal('PARSE_ERROR');
      } else if (!isObject(parsed.json) || 'error' in parsed.json || !Array.isArray(parsed.json.results)) {
        should.exist(outcome.error, 'unexpected body resolved');
        outcome.error.code.should.equal('API_ERROR');
      } else {
        should.not.exist(outcome.error);
        /** @type {any} */ (outcome.value).should.eql(parsed.json.results);
        return;
      }
      outcome.error.should.be.an.instanceOf(Error);
      outcome.error.status.should.equal(status);
      outcome.error.message.should.be.a.String().and.not.be.empty();
    }));

  it('rejects any fetch or body failure with an Error carrying a string code', () =>
    forAll(async (g) => {
      const value = failureValue(g);
      const atBody = g.int(0, 1) === 1;
      fetchImpl = atBody
        ? async () => ({ ok: true, status: 200, text: () => Promise.reject(value) })
        : () => Promise.reject(value);

      const outcome = await settle(client.getUsersAsync({}, { timeout: g.pick([undefined, 60000]) }));

      should.exist(outcome.error, 'a failure resolved');
      const error = outcome.error;
      error.should.be.an.instanceOf(Error);
      error.code.should.be.a.String();
      if (error.name === 'AbortError' || error.name === 'TimeoutError') {
        error.code.should.equal('ABORT_ERROR');
      } else if (
        value instanceof Error &&
        typeof (/** @type {any} */ (value).code) === 'string' &&
        /** @type {any} */ (value).code
      ) {
        // An underlying error's string code is kept, even when the error had to be copied.
        error.code.should.equal(/** @type {any} */ (value).code);
      } else {
        error.code.should.be.oneOf(CODES);
      }
      if (value instanceof Error) {
        error.name.should.equal(value.name);
        error.message.should.equal(value.message);
      }
    }));
});
