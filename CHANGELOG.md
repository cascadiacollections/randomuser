# Changelog

All notable changes to this package are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [1.3.0] - Unreleased

The first release since 1.2.2 (September 2021).

### Added

- `getUsersAsync(params?, options?)`: a promise-based API. `options.signal` takes an
  `AbortSignal` to cancel the request, and `options.timeout` sets a timeout in
  milliseconds that also covers reading the response body.
- Typed errors: a failed `getUsersAsync` rejects with an `Error` whose `code` is
  `ABORT_ERROR`, `HTTP_ERROR` (non-2xx, with `status`), `API_ERROR`, `PARSE_ERROR`
  (a 2xx body that is not JSON), `PARAMS_ERROR` or `NETWORK_ERROR`. A system code
  such as `ECONNREFUSED` is kept.
- TypeScript types for parameters (`RandomUserParams`), request options
  (`AsyncRequestOptions`) and errors (`RandomUserError`), with doc comments.
- `getUsers(callback)` without params is now typed as an overload. It already worked at runtime.

### Changed

- The `request` dependency, which is deprecated, has been replaced with `node-fetch` 2.
- `null` and `undefined` parameter values are left out of the query string. Before,
  they were sent as the strings `"null"` and `"undefined"`.
- Array parameters are still sent as one comma-separated value (`nat=us,gb`), as
  the API expects. Empty arrays are now left out.

### Deprecated

- `getUsers(params, callback)`. Use `getUsersAsync` instead. The callback API will be
  removed in the next major version.

### Fixed

- `getUsers` no longer crashes the process when a request fails. In 1.2.2 a network
  error was thrown from inside the response handler, where nothing could catch it.
  Failures are now logged with `console.error`, and the callback is not called,
  because its signature has no error argument. Use `getUsersAsync` to handle errors.
- An exception thrown by your `getUsers` callback is an ordinary uncaught exception
  again, not an unhandled promise rejection. The callback now runs on a microtask
  after the response arrives.
- A response without a `results` array, or with an `error` field, is reported as an
  error instead of passing `undefined` to the callback.
- A response body that starts with a UTF-8 byte order mark is parsed as JSON, as
  WHATWG `fetch` does, instead of failing with `PARSE_ERROR`.
- `code` is always a string. A `DOMException` (whose `code` is a read-only number)
  now rejects with `ABORT_ERROR` for `AbortError` and `TimeoutError`, and
  `NETWORK_ERROR` otherwise, instead of a `TypeError` or a numeric `code`. A frozen
  error keeps its system code, such as `ECONNREFUSED`.

[1.3.0]: https://github.com/cascadiacollections/randomuser/compare/v1.2.2...v1.3.0
