import fetch = require('node-fetch');
import { types } from 'util';
import { URLSearchParams } from 'url';
import type { IRandomUserResponse, Result, RandomUserParams, RandomUserError, AsyncRequestOptions } from './types';

const BASE_URL: string = 'https://randomuser.me/api/';

/**
 * Largest delay `setTimeout` accepts; anything above it fires after 1ms.
 */
const MAX_TIMEOUT_MS: number = 2 ** 31 - 1;

function createSearchParams(params: unknown): URLSearchParams {
    const queryParams = new URLSearchParams();

    if (params === null || typeof params !== 'object') {
        return queryParams;
    }

    for (const [key, value] of Object.entries(params)) {
        if (Array.isArray(value)) {
            // The API reads list params as one comma-separated value (`nat=us,gb`);
            // repeated keys would only send one of them.
            const items: string[] = value
                .filter((item: unknown) => item !== null && item !== undefined)
                .map((item: unknown) => String(item));
            if (items.length > 0) {
                queryParams.append(key, items.join(','));
            }
        } else if (value !== null && value !== undefined) {
            queryParams.append(key, String(value));
        }
    }

    return queryParams;
}

function createError(message: string, code: string, status?: number): RandomUserError {
    const error: RandomUserError = new Error(message);
    error.code = code;
    if (status !== undefined) {
        error.status = status;
    }
    return error;
}

function describeValue(value: unknown): string {
    try {
        return String(value);
    } catch {
        // Object.prototype.toString can also throw when reading Symbol.toStringTag.
        return 'Unknown error';
    }
}

function readErrorName(error: unknown): string | undefined {
    if (!(error instanceof Error || types.isNativeError(error))) {
        return undefined;
    }
    try {
        const name: unknown = error.name;
        return typeof name === 'string' ? name : undefined;
    } catch {
        return undefined;
    }
}

function isAbortName(name: string | undefined): boolean {
    return name === 'AbortError' || name === 'TimeoutError';
}

function readErrorCode(error: RandomUserError): unknown {
    try {
        return error.code;
    } catch {
        // A throwing getter must not replace the original fetch failure.
        return undefined;
    }
}

interface IErrorMessage {
    readonly text: string;
    readonly isString: boolean;
}

function tryReadErrorMessage(error: Error): IErrorMessage | undefined {
    try {
        const message: unknown = error.message;
        return typeof message === 'string'
            ? { text: message, isString: true }
            : { text: describeValue(message), isString: false };
    } catch {
        // A throwing getter must not replace the original failure.
        return undefined;
    }
}

function readErrorMessage(error: Error): string {
    return tryReadErrorMessage(error)?.text ?? 'Unknown error';
}

function normalizeError(error: unknown): RandomUserError {
    // Errors from other contexts need a local copy to satisfy instanceof Error.
    const local = error instanceof Error;
    if (!local && !types.isNativeError(error)) {
        return createError(`Request failed: ${describeValue(error)}`, 'NETWORK_ERROR');
    }

    const existing: unknown = readErrorCode(error);
    const name = readErrorName(error);
    let code: string;
    if (isAbortName(name)) {
        code = 'ABORT_ERROR';
    } else if (typeof existing === 'string' && existing !== '') {
        code = existing;
    } else {
        code = 'NETWORK_ERROR';
    }

    // Return a usable Error even when the original name getter throws.
    if (name === undefined) {
        return createError(readErrorMessage(error), code);
    }
    if (local && existing !== code) {
        try {
            (error as RandomUserError).code = code;
        } catch {
            // Frozen, or `code` is read-only (DOMException's numeric `code` getter).
        }
    }
    const message = tryReadErrorMessage(error);
    if (local && message?.isString && readErrorCode(error) === code) {
        return error;
    }

    const copy: RandomUserError = createError(message?.text ?? 'Unknown error', code);
    copy.name = name;
    return copy;
}

function normalizeTimeout(timeout: unknown): number | undefined {
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
        return undefined;
    }
    return Math.min(timeout, MAX_TIMEOUT_MS);
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function apiErrorMessage(json: Record<string, unknown>): string | undefined {
    return typeof json.error === 'string' && json.error !== '' ? json.error : undefined;
}

/**
 * node-fetch 2's `text()` keeps a leading byte order mark, which `JSON.parse` rejects.
 * WHATWG fetch drops it, so do the same.
 */
function stripBom(text: string): string {
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function httpError(res: fetch.Response): Promise<RandomUserError> {
    let message: string | undefined;

    try {
        const body: unknown = JSON.parse(stripBom(await res.text()));
        if (isObject(body)) {
            message = apiErrorMessage(body);
        }
    } catch (error: unknown) {
        if (isAbortName(readErrorName(error))) {
            throw error;
        }
        // Not JSON (or unreadable): fall back to the status line.
    }

    const statusLine = `${res.status}${res.statusText ? ' ' + res.statusText : ''}`;
    return createError(message ?? `Request failed with status ${statusLine}`, 'HTTP_ERROR', res.status);
}

interface IRandomUser {
    /**
     * Retrieves randomly generated users from API with optional parameters.
     *
     * @param {RandomUserParams}    params    Optional parameters for user generation API request
     * @param {Function}  callback    Callback function that will be called when the processing is done.
     * @deprecated Use getUsersAsync instead. This method will be removed in the next major version.
     */
    getUsers(callback: (body: Result[]) => void): RandomUser;
    getUsers(params?: RandomUserParams, callback?: (body: Result[]) => void): RandomUser;

    /**
     * Retrieves randomly generated users from API with optional parameters asynchronously.
     *
     * @param {RandomUserParams}    params    Optional parameters for user generation API request
     * @param {AsyncRequestOptions}    options    Optional request configuration options
     * @returns {Promise<Result[]>} Promise that resolves with the generated user data
     */
    getUsersAsync(params?: RandomUserParams, options?: AsyncRequestOptions): Promise<Result[]>;
}

class RandomUser implements IRandomUser {
    /**
     * Constructor.
     *
     * @returns RandomUser
     */
    public constructor() {
        if (!(this instanceof RandomUser)) {
            return new RandomUser();
        }
    }

    /**
     * @param params the optional parameters for user generation API request
     * @param callback the callback function that will be called when the processing is done
     * @returns RandomUser
     * @deprecated Use getUsersAsync instead. This method will be removed in the next major version.
     */
    public getUsers(callback: (body: Result[]) => void): RandomUser;
    public getUsers(params?: RandomUserParams, callback?: (body: Result[]) => void): RandomUser;
    /**
     * @param params the optional parameters for user generation API request
     * @param callback the callback function that will be called when the processing is done
     * @returns RandomUser
     * @deprecated Use getUsersAsync instead. This method will be removed in the next major version.
     */
    public getUsers(
        params?: RandomUserParams | ((body: Result[]) => void),
        callback?: (body: Result[]) => void
    ): RandomUser {
        if (typeof params === 'function') {
            callback = params;
            params = undefined;
        }

        if (typeof callback !== 'function') {
            throw new Error('ERROR: Invalid callback function.');
        }

        const onResults: (body: Result[]) => void = callback;

        this.getUsersAsync(params).then(
            (results: Result[]) => {
                // Call back outside the promise chain so an exception thrown by the
                // callback is an ordinary uncaught exception, not an unhandled rejection.
                queueMicrotask(() => onResults(results));
            },
            (error: unknown) => {
                // The callback signature has no error argument: log and drop it.
                console.error('Error fetching random users:', error);
            }
        );

        return this;
    }

    /**
     * Retrieves randomly generated users from API with optional parameters asynchronously.
     *
     * @param params the optional parameters for user generation API request
     * @param options optional request configuration
     * @returns Promise that resolves with the generated user data
     * @throws {RandomUserError} If the API returns an error or the request fails. `code` is
     *   `ABORT_ERROR` (aborted or timed out), `HTTP_ERROR` (non-2xx status, see `status`),
     *   `API_ERROR` (error or unexpected response body), `PARSE_ERROR` (2xx response
     *   body is not valid JSON), `PARAMS_ERROR` (params could not be
     *   serialised) or `NETWORK_ERROR` (any other failure; an underlying error that
     *   already has a `code`, such as node-fetch's `ECONNREFUSED`, keeps it).
     *
     * @example
     * // Get 5 male users with a specific seed
     * const users = await client.getUsersAsync({
     *   seed: "foxie",
     *   results: 5,
     *   gender: "male"
     * });
     *
     * @example
     * // With request cancellation
     * const controller = new AbortController();
     * const timeoutId = setTimeout(() => controller.abort(), 5000);
     * try {
     *   const users = await client.getUsersAsync({}, { signal: controller.signal });
     *   clearTimeout(timeoutId);
     *   return users;
     * } catch (error) {
     *   if (error.name === 'AbortError') {
     *     console.log('Request was cancelled');
     *   }
     *   throw error;
     * }
     */
    public async getUsersAsync(params?: RandomUserParams, options?: AsyncRequestOptions): Promise<Result[]> {
        const timeout: number | undefined = normalizeTimeout(options?.timeout);
        const callerSignal: AbortSignal | undefined = options?.signal ?? undefined;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        let removeAbortForwarder: (() => void) | undefined;

        try {
            let url: string;
            try {
                url = BASE_URL + '?' + createSearchParams(params).toString();
            } catch (error: unknown) {
                const message = error instanceof Error ? readErrorMessage(error) : describeValue(error);
                throw createError(`Invalid request parameters: ${message}`, 'PARAMS_ERROR');
            }

            const fetchOptions: fetch.RequestInit = {};
            let signal: AbortSignal | undefined = callerSignal;

            if (timeout !== undefined) {
                const controller = new AbortController();
                timeoutId = setTimeout(() => controller.abort(), timeout);

                if (!callerSignal) {
                    signal = controller.signal;
                } else if (typeof AbortSignal.any === 'function' && callerSignal instanceof AbortSignal) {
                    signal = AbortSignal.any([callerSignal, controller.signal]);
                } else if (
                    typeof callerSignal === 'object' &&
                    typeof callerSignal.addEventListener === 'function' &&
                    typeof callerSignal.removeEventListener === 'function'
                ) {
                    // AbortSignal.any is unavailable or the caller passed a non-native
                    // AbortSignal (such as abort-controller or a cross-realm signal):
                    // forward the caller's abort by hand.
                    const forwardAbort = (): void => controller.abort();
                    if (callerSignal.aborted) {
                        forwardAbort();
                    } else {
                        callerSignal.addEventListener('abort', forwardAbort, { once: true });
                        removeAbortForwarder = () => callerSignal.removeEventListener('abort', forwardAbort);
                    }
                    signal = controller.signal;
                } else {
                    signal = callerSignal;
                }
            }

            if (signal) {
                fetchOptions.signal = signal;
            }

            const res = await fetch(url, fetchOptions);

            if (!res.ok) {
                throw await httpError(res);
            }

            // Keep the timer running while the body is read, so the timeout covers it.
            const text: string = stripBom(await res.text());
            let json: unknown;
            try {
                json = JSON.parse(text);
            } catch (error: unknown) {
                const message = error instanceof Error ? readErrorMessage(error) : describeValue(error);
                throw createError(`Invalid JSON from the RandomUser API: ${message}`, 'PARSE_ERROR', res.status);
            }

            if (!isObject(json)) {
                throw createError('Unexpected response from the RandomUser API', 'API_ERROR', res.status);
            }

            if ('error' in json) {
                throw createError(
                    apiErrorMessage(json) ?? 'The RandomUser API returned an error',
                    'API_ERROR',
                    res.status
                );
            }

            if (!Array.isArray(json.results)) {
                throw createError(
                    'Unexpected response from the RandomUser API: missing results',
                    'API_ERROR',
                    res.status
                );
            }

            return (json as unknown as IRandomUserResponse).results;
        } catch (error: unknown) {
            throw normalizeError(error);
        } finally {
            if (timeoutId !== undefined) {
                clearTimeout(timeoutId);
            }
            removeAbortForwarder?.();
        }
    }
}

// Use the CommonJS module.exports pattern to maintain backward compatibility
// This allows existing code to continue using: const RandomUser = require('randomuser')
export = RandomUser;
