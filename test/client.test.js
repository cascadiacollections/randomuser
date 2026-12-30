// @ts-check
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
const should = require('should');

// The client uses `require('node-fetch')`, not the global fetch, so stub the
// module itself (via the require cache) before the client is loaded. No test
// in this file touches the network.
const realFetch = require('node-fetch');
const { Response } = realFetch;

/** @typedef {(url: string, options?: any) => Promise<any>} FetchImpl */

/** @type {FetchImpl} */
let fetchImpl;
/** @type {{ url: string, options?: any }[]} */
const calls = [];

/** @type {FetchImpl} */
function fetchStub(url, options) {
  calls.push({ url, options });
  return fetchImpl(url, options);
}
Object.assign(fetchStub, realFetch);
const nodeFetchPath = require.resolve('node-fetch');
require.cache[nodeFetchPath] = /** @type {any} */ ({
  id: nodeFetchPath,
  filename: nodeFetchPath,
  loaded: true,
  exports: fetchStub
});

const RandomUser = require('..');

const ROOT = path.resolve(__dirname, '..');
const USERS = [{ name: { first: 'Test', last: 'User' } }];

/** @param {unknown} body @param {number} [status] */
const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** @returns {Error} */
function abortError() {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

/** Resolves once `signal` aborts, mimicking node-fetch's abort handling. */
function rejectOnAbort(signal) {
  return new Promise((_resolve, reject) => {
    if (!signal) {
      return;
    }
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
}

/** A fetch that only settles when its signal aborts. */
const hangingFetch = (_url, options) => rejectOnAbort(options && options.signal);

/** A fetch that resolves with users after `ms`, unless its signal aborts first. */
const slowFetch = (ms) => (_url, options) =>
  Promise.race([
    new Promise((resolve) => setTimeout(() => resolve(jsonResponse({ results: USERS })), ms)),
    rejectOnAbort(options && options.signal)
  ]);

/** @param {Promise<unknown>} promise */
async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return /** @type {any} */ (error);
  }
  throw new Error('Expected the promise to reject');
}

/**
 * Runs `body` in a fresh Node process with node-fetch stubbed by `fetchSource`
 * (a function expression). Reports which process-level error events fired.
 * @param {string} fetchSource
 * @param {string} body
 */
function runInChild(fetchSource, body) {
  const script = `
    'use strict';
    const nodeFetchPath = require.resolve('node-fetch', { paths: [${JSON.stringify(ROOT)}] });
    const realFetch = require(nodeFetchPath);
    const stub = Object.assign(${fetchSource}, realFetch);
    require.cache[nodeFetchPath] = { id: nodeFetchPath, filename: nodeFetchPath, loaded: true, exports: stub };
    const RandomUser = require(${JSON.stringify(ROOT)});
    const start = Date.now();
    process.on('unhandledRejection', (e) => { console.log('UNHANDLED_REJECTION ' + (e && e.message)); process.exit(3); });
    process.on('uncaughtException', (e) => { console.log('UNCAUGHT_EXCEPTION ' + (e && e.message)); process.exit(4); });
    process.on('exit', () => console.log('ELAPSED ' + (Date.now() - start)));
    ${body}
  `;
  const child = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
}

describe('RandomUser Client', function () {
  this.timeout(5000);

  /** @type {any} */
  let r;
  /** @type {typeof console.error} */
  let originalConsoleError;
  /** @type {unknown[][]} */
  let logged;

  beforeEach(() => {
    r = new RandomUser();
    calls.length = 0;
    fetchImpl = async () => jsonResponse({ results: USERS });
    logged = [];
    originalConsoleError = console.error;
    console.error = (...args) => {
      logged.push(args);
    };
  });

  afterEach(() => {
    console.error = originalConsoleError;
  });

  describe('API Interface', () => {
    it('should have a getUsers method', () => {
      should.exist(r.getUsers);
      r.getUsers.should.be.a.Function();
    });

    it('should have a getUsersAsync method', () => {
      should.exist(r.getUsersAsync);
      r.getUsersAsync.should.be.a.Function();
    });

    it('should throw error if callback is not typeof function', () => {
      (function () {
        r.getUsers(null, null, 'string');
      }).should.throwError('ERROR: Invalid callback function.');
    });

    it('getUsers should return the RandomUser instance for chaining', () => {
      const result = r.getUsers(() => {});
      should.exist(result);
      result.should.equal(r);
    });

    it('uses the stubbed node-fetch', async () => {
      const users = await r.getUsersAsync({ results: 1 });
      users.should.eql(USERS);
      calls.should.have.length(1);
      calls[0].url.should.equal('https://randomuser.me/api/?results=1');
    });
  });

  describe('Callback API', () => {
    it('passes results to the callback', async () => {
      const users = await new Promise((resolve) => r.getUsers({ results: 1 }, resolve));
      users.should.eql(USERS);
    });

    it('logs a failed request and does not crash the process', () => {
      const child = runInChild(
        `async () => { throw new Error('network down'); }`,
        `new RandomUser().getUsers({}, () => console.log('CALLBACK'));`
      );
      should(child.status).equal(0, child.stdout + child.stderr);
      child.stdout.should.not.match(/CALLBACK|UNHANDLED_REJECTION/);
      child.stderr.should.match(/Error fetching random users:[\s\S]*network down/);
    });

    it('logs an API error body and does not crash the process', () => {
      const child = runInChild(
        `async () => new realFetch.Response('{"error":"Uh oh"}')`,
        `new RandomUser().getUsers({}, () => console.log('CALLBACK'));`
      );
      should(child.status).equal(0, child.stdout + child.stderr);
      child.stdout.should.not.match(/CALLBACK|UNHANDLED_REJECTION/);
      child.stderr.should.match(/Uh oh/);
    });

    it('surfaces a throwing callback as an uncaught exception, not an unhandled rejection', () => {
      const child = runInChild(
        `async () => new realFetch.Response('{"results":[]}')`,
        `new RandomUser().getUsers({}, () => { throw new Error('boom in callback'); });`
      );
      child.stdout.should.match(/UNCAUGHT_EXCEPTION boom in callback/);
      child.stdout.should.not.match(/UNHANDLED_REJECTION/);
      child.stderr.should.not.match(/Error fetching random users/);
    });

    it('treats null params as no params', async () => {
      const users = await new Promise((resolve) => r.getUsers(null, resolve));
      users.should.eql(USERS);
      calls[0].url.should.equal('https://randomuser.me/api/?');
    });
  });

  describe('Parameters', () => {
    it('treats null params as no params', async () => {
      await r.getUsersAsync(null);
      calls[0].url.should.equal('https://randomuser.me/api/?');
    });

    it('skips null and undefined values instead of sending "null"', async () => {
      await r.getUsersAsync({ results: null, seed: undefined, gender: 'female', nat: ['us', null, 'gb'] });
      calls[0].url.should.equal('https://randomuser.me/api/?gender=female&nat=us%2Cgb');
    });

    it('sends array params as one comma-separated value', async () => {
      await r.getUsersAsync({ inc: ['name', 'email'] });
      calls[0].url.should.equal('https://randomuser.me/api/?inc=name%2Cemail');
      new URL(calls[0].url).searchParams.getAll('inc').should.eql(['name,email']);
    });

    it('leaves out empty arrays and arrays of only null or undefined', async () => {
      await r.getUsersAsync({ nat: [], inc: [null, undefined], gender: 'male' });
      calls[0].url.should.equal('https://randomuser.me/api/?gender=male');
    });

    it('rejects with a code when params cannot be serialised', async () => {
      const error = await rejectionOf(
        r.getUsersAsync({
          seed: {
            toString() {
              throw new Error('nope');
            }
          }
        })
      );
      error.should.be.an.instanceOf(Error);
      error.code.should.equal('PARAMS_ERROR');
      calls.should.have.length(0);
    });
  });

  describe('Responses', () => {
    for (const [label, body] of [
      ['an empty body', ''],
      ['an HTML page', '<html>maintenance</html>'],
      ['truncated JSON', '{"results": [']
    ]) {
      it(`rejects ${label} on a 200 with PARSE_ERROR`, async () => {
        fetchImpl = async () => new Response(body, { status: 200 });
        const error = await rejectionOf(r.getUsersAsync());
        error.code.should.equal('PARSE_ERROR');
        error.status.should.equal(200);
        error.message.should.match(/Invalid JSON/);
      });
    }

    it('rejects an HTTP error status with HTTP_ERROR and the status', async () => {
      fetchImpl = async () => new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });
      const error = await rejectionOf(r.getUsersAsync());
      error.code.should.equal('HTTP_ERROR');
      error.status.should.equal(503);
      error.message.should.match(/503/);
    });

    it('prefers the JSON error message from an HTTP error body', async () => {
      fetchImpl = async () => jsonResponse({ error: 'Too many requests' }, 429);
      const error = await rejectionOf(r.getUsersAsync());
      error.code.should.equal('HTTP_ERROR');
      error.status.should.equal(429);
      error.message.should.equal('Too many requests');
    });

    it('rejects an empty API error string as an API error', async () => {
      fetchImpl = async () => jsonResponse({ error: '' });
      const error = await rejectionOf(r.getUsersAsync());
      error.code.should.equal('API_ERROR');
      error.message.should.not.be.empty();
    });

    it('rejects an API error message with API_ERROR', async () => {
      fetchImpl = async () => jsonResponse({ error: 'Uh oh, something has gone wrong.' });
      const error = await rejectionOf(r.getUsersAsync());
      error.code.should.equal('API_ERROR');
      error.message.should.equal('Uh oh, something has gone wrong.');
    });

    for (const [label, body] of [
      ['null', null],
      ['a number', 42],
      ['an array', []],
      ['an object without results', { info: {} }],
      ['non-array results', { results: 'nope' }]
    ]) {
      it(`rejects a body that is ${label} with API_ERROR`, async () => {
        fetchImpl = async () => jsonResponse(body);
        const error = await rejectionOf(r.getUsersAsync());
        error.code.should.equal('API_ERROR');
      });
    }

    for (const [label, value] of [
      ['a string', 'socket hang up'],
      ['undefined', undefined],
      ['a null-prototype object', Object.create(null)],
      [
        'a throwing toStringTag getter',
        {
          get [Symbol.toStringTag]() {
            throw new Error('no tag');
          }
        }
      ]
    ]) {
      it(`normalises a fetch rejection with ${label} into an Error`, async () => {
        fetchImpl = () => Promise.reject(value);
        const error = await rejectionOf(r.getUsersAsync());
        error.should.be.an.instanceOf(Error);
        error.code.should.equal('NETWORK_ERROR');
      });
    }
    it('accepts a 200 JSON body that starts with a byte order mark', async () => {
      fetchImpl = async () => new Response('\ufeff' + JSON.stringify({ results: USERS }), { status: 200 });
      const users = await r.getUsersAsync();
      users.should.eql(USERS);
    });

    it('reads the error message from an HTTP error body that starts with a byte order mark', async () => {
      fetchImpl = async () => new Response('\ufeff{"error":"Too many requests"}', { status: 429 });
      const error = await rejectionOf(r.getUsersAsync());
      error.code.should.equal('HTTP_ERROR');
      error.message.should.equal('Too many requests');
    });

    for (const [label, value, code] of [
      // DOMException's `code` is a read-only numeric getter, so it cannot be overwritten.
      ['a DOMException AbortError', new DOMException('This operation was aborted', 'AbortError'), 'ABORT_ERROR'],
      ['a DOMException TimeoutError', new DOMException('The operation timed out.', 'TimeoutError'), 'ABORT_ERROR'],
      ['a DOMException NetworkError', new DOMException('Network failure', 'NetworkError'), 'NETWORK_ERROR'],
      [
        'a system error from another context',
        require('node:vm').runInNewContext("Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })"),
        'ECONNREFUSED'
      ],
      [
        'a frozen error with a system code',
        Object.freeze(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })),
        'ECONNREFUSED'
      ],
      [
        'an error with a throwing code getter',
        Object.defineProperty(new Error('offline'), 'code', {
          get() {
            throw new Error('unreadable code');
          }
        }),
        'NETWORK_ERROR'
      ],
      [
        'an error with a read-only empty code',
        Object.defineProperty(new Error('read-only'), 'code', { value: '', writable: false }),
        'NETWORK_ERROR'
      ]
    ]) {
      it(`normalises ${label} into an Error with code ${code}`, async () => {
        fetchImpl = () => Promise.reject(value);
        const error = await rejectionOf(r.getUsersAsync());
        error.should.be.an.instanceOf(Error);
        error.code.should.equal(code);
        error.name.should.equal(value.name);
        error.message.should.equal(value.message);
      });
    }
  });

  it('preserves a network failure when the error name getter throws', async () => {
    const failure = Object.defineProperty(new Error('offline'), 'name', {
      get() {
        throw new Error('unreadable name');
      }
    });
    fetchImpl = () => Promise.reject(failure);
    const error = await rejectionOf(r.getUsersAsync());
    error.message.should.equal('offline');
    error.code.should.equal('NETWORK_ERROR');
    error.name.should.equal('Error');
  });

  it('normalises a non-string error name to a usable Error', async () => {
    for (const [label, value, code] of [
      [
        'a Symbol name',
        Object.defineProperty(new Error('offline'), 'name', { value: Symbol('bad-name') }),
        'NETWORK_ERROR'
      ],
      [
        'an object name whose toString throws',
        Object.defineProperty(new Error('offline'), 'name', {
          value: {
            toString() {
              throw new Error('unreadable name');
            }
          }
        }),
        'NETWORK_ERROR'
      ],
      [
        'a cross-context error with a Symbol name and system code',
        require('node:vm').runInNewContext(
          "Object.defineProperty(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }), 'name', { value: Symbol('bad-name') })"
        ),
        'ECONNREFUSED'
      ]
    ]) {
      fetchImpl = () => Promise.reject(value);
      const error = await rejectionOf(r.getUsersAsync());
      should(error).be.an.instanceOf(Error, String(label));
      should(error.code).equal(code, String(label));
      should(error.name).equal('Error', String(label));
      should(String(error)).match(/^Error: (offline|refused)$/);
    }
  });

  it('returns a readable message when a local fetch error has a throwing message getter', async () => {
    const failure = Object.defineProperty(new Error('offline'), 'message', {
      get() {
        throw new Error('unreadable message');
      }
    });
    fetchImpl = () => Promise.reject(failure);
    const error = await rejectionOf(r.getUsersAsync());
    should(error.code).equal('NETWORK_ERROR');
    should(error.message).equal('Unknown error');
  });

  it('normalises a local fetch error with a non-string message to a usable Error', async () => {
    for (const [label, value, code, expectedMessage] of [
      [
        'a Symbol message',
        Object.defineProperty(new Error('offline'), 'message', { value: Symbol('bad-message') }),
        'NETWORK_ERROR',
        'Symbol(bad-message)'
      ],
      [
        'an object message whose toString throws',
        Object.defineProperty(new Error('offline'), 'message', {
          value: {
            toString() {
              throw new Error('unreadable message');
            }
          }
        }),
        'NETWORK_ERROR',
        'Unknown error'
      ],
      [
        'a Symbol message with a system code',
        Object.defineProperty(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }), 'message', {
          value: Symbol('bad-message')
        }),
        'ECONNREFUSED',
        'Symbol(bad-message)'
      ]
    ]) {
      fetchImpl = () => Promise.reject(value);
      const error = await rejectionOf(r.getUsersAsync());
      should(error).be.an.instanceOf(Error, String(label));
      should(error.code).equal(code, String(label));
      should(error.name).equal('Error', String(label));
      should(error.message).equal(expectedMessage, String(label));
      should(String(error)).equal(`Error: ${expectedMessage}`, String(label));
    }
  });

  it('preserves the error code when a copied fetch error has a throwing message getter', async () => {
    const failure = require('node:vm').runInNewContext(
      "Object.defineProperty(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }), 'message', { get() { throw new Error('unreadable message'); } })"
    );
    fetchImpl = () => Promise.reject(failure);
    const error = await rejectionOf(r.getUsersAsync());
    should(error).be.an.instanceOf(Error);
    should(error.code).equal('ECONNREFUSED');
    should(error.message).equal('Unknown error');
    should(error.name).equal('Error');
  });

  it('preserves NETWORK_ERROR when both name and message getters throw', async () => {
    const failure = new Error('offline');
    Object.defineProperty(failure, 'name', {
      get() {
        throw new Error('unreadable name');
      }
    });
    Object.defineProperty(failure, 'message', {
      get() {
        throw new Error('unreadable message');
      }
    });
    fetchImpl = () => Promise.reject(failure);
    const error = await rejectionOf(r.getUsersAsync());
    should(error).be.an.instanceOf(Error);
    should(error.code).equal('NETWORK_ERROR');
    should(error.message).equal('Unknown error');
    should(error.name).equal('Error');
  });

  it('preserves PARAMS_ERROR when a parameter error has a throwing message getter', async () => {
    const paramError = Object.defineProperty(new Error('bad param'), 'message', {
      get() {
        throw new Error('unreadable param message');
      }
    });
    const error = await rejectionOf(
      r.getUsersAsync({
        seed: {
          toString() {
            throw paramError;
          }
        }
      })
    );
    should(error).be.an.instanceOf(Error);
    should(error.code).equal('PARAMS_ERROR');
    should(error.message).equal('Invalid request parameters: Unknown error');
    calls.should.have.length(0);
  });

  it('preserves ABORT_ERROR when a read-only abort error has a throwing message getter', async () => {
    const failure = Object.freeze(
      Object.defineProperty(Object.assign(new Error('aborted'), { name: 'AbortError' }), 'message', {
        get() {
          throw new Error('unreadable abort message');
        }
      })
    );
    fetchImpl = () => Promise.reject(failure);
    const error = await rejectionOf(r.getUsersAsync());
    should(error).be.an.instanceOf(Error);
    should(error.code).equal('ABORT_ERROR');
    should(error.name).equal('AbortError');
    should(error.message).equal('Unknown error');
  });

  describe('Abort and timeout', () => {
    it('should handle pre-aborted controller', async () => {
      fetchImpl = hangingFetch;
      const controller = new AbortController();
      controller.abort();
      const error = await rejectionOf(r.getUsersAsync({}, { signal: controller.signal }));
      error.code.should.equal('ABORT_ERROR');
    });

    it('times out with ABORT_ERROR', async () => {
      fetchImpl = hangingFetch;
      const error = await rejectionOf(r.getUsersAsync({}, { timeout: 10 }));
      error.code.should.equal('ABORT_ERROR');
    });

    it('applies the timeout while the body is being read', async () => {
      fetchImpl = async (_url, options) => ({
        ok: true,
        status: 200,
        json: () => rejectOnAbort(options.signal),
        text: () => rejectOnAbort(options.signal)
      });
      const error = await rejectionOf(r.getUsersAsync({}, { timeout: 10 }));
      error.code.should.equal('ABORT_ERROR');
    });
    it('preserves timeouts while reading an HTTP error body', async () => {
      fetchImpl = async (_url, options) => ({
        ok: false,
        status: 503,
        text: () => rejectOnAbort(options.signal)
      });
      const error = await rejectionOf(r.getUsersAsync({}, { timeout: 10 }));
      error.code.should.equal('ABORT_ERROR');
    });

    it('applies the timeout when a caller signal is also given', async () => {
      fetchImpl = hangingFetch;
      const controller = new AbortController();
      const error = await rejectionOf(r.getUsersAsync({}, { signal: controller.signal, timeout: 10 }));
      error.code.should.equal('ABORT_ERROR');
    });

    it('still honours the caller signal when a timeout is also given', async () => {
      fetchImpl = hangingFetch;
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 10);
      const error = await rejectionOf(r.getUsersAsync({}, { signal: controller.signal, timeout: 60000 }));
      error.code.should.equal('ABORT_ERROR');
    });

    describe('without AbortSignal.any', () => {
      /** @type {PropertyDescriptor | undefined} */
      let descriptor;

      beforeEach(() => {
        descriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
        // @ts-ignore deleting a built-in for the fallback path
        delete AbortSignal.any;
      });

      afterEach(() => {
        if (descriptor) {
          Object.defineProperty(AbortSignal, 'any', descriptor);
        }
      });

      it('applies the timeout with a caller signal', async () => {
        fetchImpl = hangingFetch;
        const controller = new AbortController();
        const error = await rejectionOf(r.getUsersAsync({}, { signal: controller.signal, timeout: 10 }));
        error.code.should.equal('ABORT_ERROR');
      });

      it('forwards a caller abort', async () => {
        fetchImpl = hangingFetch;
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 10);
        const error = await rejectionOf(r.getUsersAsync({}, { signal: controller.signal, timeout: 60000 }));
        error.code.should.equal('ABORT_ERROR');
      });

      it('forwards an already-aborted caller signal', async () => {
        fetchImpl = hangingFetch;
        const controller = new AbortController();
        controller.abort();
        const error = await rejectionOf(r.getUsersAsync({}, { signal: controller.signal, timeout: 60000 }));
        error.code.should.equal('ABORT_ERROR');
      });
    });

    describe('with a non-native AbortSignal', () => {
      /** Minimal non-native AbortController/AbortSignal (like abort-controller or a cross-realm signal). */
      function createForeignController() {
        class ForeignAbortSignal extends EventTarget {
          constructor() {
            super();
            this.aborted = false;
            this.removed = 0;
          }
          /** @param {string} type @param {EventListenerOrEventListenerObject} listener */
          removeEventListener(type, listener) {
            if (type === 'abort') {
              this.removed += 1;
            }
            return super.removeEventListener(type, listener);
          }
        }
        Object.defineProperty(ForeignAbortSignal, 'name', { value: 'AbortSignal' });
        const signal = new ForeignAbortSignal();
        return {
          signal: /** @type {any} */ (signal),
          abort() {
            signal.aborted = true;
            signal.dispatchEvent(new Event('abort'));
          }
        };
      }

      it('resolves and cleans up the abort listener when combined with a timeout', async () => {
        const controller = createForeignController();
        const users = await r.getUsersAsync({}, { signal: controller.signal, timeout: 60000 });
        users.should.eql(USERS);
        controller.signal.removed.should.equal(1);
      });

      it('applies the timeout with a non-native caller signal', async () => {
        fetchImpl = hangingFetch;
        const controller = createForeignController();
        const error = await rejectionOf(r.getUsersAsync({}, { signal: controller.signal, timeout: 10 }));
        error.code.should.equal('ABORT_ERROR');
        controller.signal.removed.should.equal(1);
      });

      it('forwards a non-native caller abort when a timeout is also given', async () => {
        fetchImpl = hangingFetch;
        const controller = createForeignController();
        setTimeout(() => controller.abort(), 10);
        const error = await rejectionOf(r.getUsersAsync({}, { signal: controller.signal, timeout: 60000 }));
        error.code.should.equal('ABORT_ERROR');
      });

      it('forwards an already-aborted non-native caller signal when a timeout is also given', async () => {
        fetchImpl = hangingFetch;
        const controller = createForeignController();
        controller.abort();
        const error = await rejectionOf(r.getUsersAsync({}, { signal: controller.signal, timeout: 60000 }));
        error.code.should.equal('ABORT_ERROR');
      });
    });

    for (const timeout of [0, -1, NaN, Infinity, -Infinity, 2 ** 40]) {
      it(`does not abort early for timeout ${timeout}`, async () => {
        fetchImpl = slowFetch(30);
        const users = await r.getUsersAsync({}, { timeout });
        users.should.eql(USERS);
      });
    }

    it('clears the timer when the request fails fast', () => {
      const child = runInChild(
        `() => Promise.reject(new Error('fail fast'))`,
        `new RandomUser().getUsersAsync({}, { timeout: 10000 }).catch((e) => console.log('REJECTED ' + e.code));`
      );
      child.stdout.should.match(/REJECTED NETWORK_ERROR/);
      const elapsed = Number(/ELAPSED (\d+)/.exec(child.stdout)?.[1]);
      elapsed.should.be.below(5000);
    });
  });
});
