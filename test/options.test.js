// @ts-check
'use strict';

// Generator options as the client sends them: `results` bounds, `seed`
// determinism, the list params (`nat`, `inc`, `exc`), `format`, and the error
// codes each failure gets. node-fetch is stubbed (no network). Bodies under
// "format" are what randomuser.me answered on 2026-12-16.
//
// Seeded loops: FUZZ_SEED=<n> replays a run (default fixed, so CI is stable);
// FUZZ_ITERATIONS=<n> runs longer.

const should = require('should');

const realFetch = require('node-fetch');
const { Response } = realFetch;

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

// Load a copy of the client bound to this file's stub, then put the require
// cache back, as properties.test.js does.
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
require.cache[nodeFetchPath] = previousFetch;
if (previousClient) {
  require.cache[clientPath] = previousClient;
} else {
  delete require.cache[clientPath];
}

const BASE_URL = 'https://randomuser.me/api/';
const SEED = Number(process.env.FUZZ_SEED ?? 20261216);
const ITERATIONS = Number(process.env.FUZZ_ITERATIONS ?? 300);

/** mulberry32. @param {number} seed */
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

const rand = prng(SEED);
/** @param {number} lo @param {number} hi */
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
/** @template T @param {readonly T[]} items @returns {T} */
const pick = (items) => items[int(0, items.length - 1)];
const word = () => Array.from({ length: int(1, 10) }, () => pick([...'abcxyzAZ09 &=?#%+,/é'])).join('');

const NATS = [
  'AU',
  'BR',
  'CA',
  'CH',
  'DE',
  'DK',
  'ES',
  'FI',
  'FR',
  'GB',
  'IE',
  'IN',
  'IR',
  'MX',
  'NL',
  'NO',
  'NZ',
  'RS',
  'TR',
  'UA',
  'US'
];
const FIELDS = [
  'gender',
  'name',
  'location',
  'email',
  'login',
  'registered',
  'dob',
  'phone',
  'cell',
  'id',
  'picture',
  'nat'
];

/** A random list param: one value, an array of values, or an array with holes. */
function listParam(/** @type {string[]} */ values) {
  return pick([
    () => pick(values),
    () => Array.from({ length: int(0, 4) }, () => pick(values)),
    () => Array.from({ length: int(1, 4) }, () => pick([pick(values), null, undefined]))
  ])();
}

/** Expected query value for a list param, or undefined when it is left out. */
function listValue(/** @type {unknown} */ value) {
  if (!Array.isArray(value)) return value == null ? undefined : String(value);
  const items = value.filter((v) => v !== null && v !== undefined).map(String);
  return items.length > 0 ? items.join(',') : undefined;
}

function forAll(/** @type {(i: number) => Promise<void> | void} */ property) {
  return (async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      try {
        await property(i);
      } catch (error) {
        console.log(`      failed at FUZZ_SEED=${SEED}, iteration ${i}`);
        throw error;
      }
    }
  })();
}

/** @param {Promise<unknown>} promise */
async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return /** @type {any} */ (error);
  }
  throw new Error('expected a rejection');
}

describe('Generator options (seeded)', function () {
  this.timeout(Math.max(10000, ITERATIONS * 20));

  /** @type {any} */
  let client;

  before(() => {
    console.log(`      FUZZ_SEED=${SEED} FUZZ_ITERATIONS=${ITERATIONS}`);
  });

  beforeEach(() => {
    client = new RandomUser();
    urls.length = 0;
    fetchImpl = async () => new Response('{"results":[],"info":{}}');
  });

  it('sends results, page, seed, gender, nat, inc and exc exactly as given, in order', () =>
    forAll(async () => {
      /** @type {Record<string, unknown>} */
      const params = {};
      const keys = ['results', 'page', 'seed', 'gender', 'nat', 'inc', 'exc', 'password'];
      for (const key of keys.filter(() => rand() < 0.6).sort(() => rand() - 0.5)) {
        params[key] = {
          // The API, not the client, owns the bounds: 0, negatives, fractions and
          // values past 5000 all go out as written (the API then answers with 1 user).
          results: () => pick([1, 5000, 5001, 0, -1, 2.5, '10', ' 3', int(1, 5000)]),
          page: () => pick([1, int(2, 100), '3']),
          seed: () => word(),
          gender: () => pick(['male', 'female', 'other']),
          nat: () => listParam(NATS.concat(NATS.map((n) => n.toLowerCase()))),
          inc: () => listParam(FIELDS),
          exc: () => listParam(FIELDS),
          password: () => pick(['upper,lower,1-16', 'special,32', 'number,8-8'])
        }[key]();
      }

      urls.length = 0;
      await client.getUsersAsync(params);
      urls.should.have.length(1);
      const url = new URL(urls[0]);
      (url.origin + url.pathname).should.equal(BASE_URL);

      /** @type {[string, string][]} */
      const expected = [];
      for (const [key, value] of Object.entries(params)) {
        const sent = listValue(value);
        if (sent !== undefined) expected.push([key, sent]);
      }
      [...url.searchParams].should.eql(expected);
    }));

  it('builds the same URL for the same params, whatever ran before, on any client', () =>
    forAll(async () => {
      const params = {
        seed: word(),
        results: int(1, 5000),
        page: int(1, 10),
        nat: listParam(NATS),
        inc: listParam(FIELDS)
      };
      urls.length = 0;
      await client.getUsersAsync(params);
      // Something unrelated in between, on the same client.
      await client.getUsersAsync({ seed: word(), results: int(1, 9), exc: listParam(FIELDS) });
      await client.getUsersAsync(params);
      await new RandomUser().getUsersAsync({ ...params });
      await new Promise((resolve) => new RandomUser().getUsers(params, resolve));

      urls.should.have.length(5);
      urls[2].should.equal(urls[0]);
      urls[3].should.equal(urls[0]);
      urls[4].should.equal(urls[0]);
      new URL(urls[0]).searchParams.get('seed').should.equal(params.seed);
    }));

  it('does not change the params object it is given', () =>
    forAll(async () => {
      const params = { seed: word(), nat: listParam(NATS), inc: [pick(FIELDS), null, pick(FIELDS)] };
      const before = structuredClone(params);
      await client.getUsersAsync(params);
      params.should.eql(before);
    }));
});

describe('Generator options (fixtures)', () => {
  /** @type {any} */
  let client;

  beforeEach(() => {
    client = new RandomUser();
    urls.length = 0;
  });

  it('returns what the API sends for results past 5000 (one user), without changing the request', async () => {
    fetchImpl = async () =>
      new Response('{"results":[{"gender":"female"}],"info":{"seed":"cov","results":1,"page":1,"version":"1.4"}}');
    const users = await client.getUsersAsync({ results: 5001, inc: 'gender', seed: 'cov' });
    users.should.eql([{ gender: 'female' }]);
    urls[0].should.equal(`${BASE_URL}?results=5001&inc=gender&seed=cov`);
  });

  for (const [format, body, contentType] of [
    ['csv', 'gender\nfemale\n', 'text/csv; charset=utf-8'],
    ['yaml', 'results:\n  - gender: female\n', 'text/x-yaml; charset=utf-8'],
    [
      'xml',
      '<?xml version="1.0" encoding="UTF-8"?><user><results><gender>female</gender></results></user>',
      'text/xml; charset=utf-8'
    ]
  ]) {
    it(`rejects format=${format} with PARSE_ERROR and the 200 status, after sending it`, async () => {
      fetchImpl = async () => new Response(body, { status: 200, headers: { 'Content-Type': contentType } });
      const error = await rejectionOf(client.getUsersAsync({ format, inc: 'gender' }));
      error.should.be.an.instanceOf(Error);
      error.code.should.equal('PARSE_ERROR');
      error.status.should.equal(200);
      urls[0].should.equal(`${BASE_URL}?format=${format}&inc=gender`);
    });
  }

  it('accepts format=pretty, which is still JSON', async () => {
    fetchImpl = async () =>
      new Response('{\n    "results": [\n        {\n            "gender": "male"\n        }\n    ]\n}');
    (await client.getUsersAsync({ format: 'pretty' })).should.eql([{ gender: 'male' }]);
  });

  it('rejects with PARAMS_ERROR when a param throws something that is not an Error', async () => {
    const error = await rejectionOf(
      client.getUsersAsync({
        nat: [
          'us',
          {
            toString() {
              throw 'not an Error';
            }
          }
        ]
      })
    );
    error.should.be.an.instanceOf(Error);
    error.code.should.equal('PARAMS_ERROR');
    error.message.should.equal('Invalid request parameters: not an Error');
    urls.should.have.length(0);
  });

  it('rejects with PARAMS_ERROR when reading the params object throws', async () => {
    const params = new Proxy(
      {},
      {
        ownKeys() {
          throw new RangeError('no keys');
        }
      }
    );
    const error = await rejectionOf(client.getUsersAsync(/** @type {any} */ (params)));
    error.code.should.equal('PARAMS_ERROR');
    error.message.should.equal('Invalid request parameters: no keys');
    urls.should.have.length(0);
  });

  it('keeps the HTTP status on every error that had a response', async () => {
    for (const [status, body, code] of /** @type {[number, string, string][]} */ ([
      [429, '{"error":"Too many requests"}', 'HTTP_ERROR'],
      [503, '<html>down</html>', 'HTTP_ERROR'],
      [200, '{"error":"Uh oh, something has gone wrong."}', 'API_ERROR'],
      [200, '{"results":null}', 'API_ERROR'],
      [200, '[]', 'API_ERROR'],
      [200, 'gender\nmale', 'PARSE_ERROR']
    ])) {
      fetchImpl = async () => new Response(body, { status });
      const error = await rejectionOf(client.getUsersAsync({ results: 1 }));
      should(error.code).equal(code, `${status} ${body}`);
      should(error.status).equal(status);
    }
  });
});
