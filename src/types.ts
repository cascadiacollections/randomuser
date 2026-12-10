/**
 * Options for asynchronous API requests
 */
export interface AsyncRequestOptions {
    /**
     * AbortSignal to cancel the request
     */
    signal?: AbortSignal;
    /**
     * Timeout in milliseconds, covering the response body as well as the headers.
     * Values that are not finite and positive disable the timeout; values above
     * 2^31 - 1 are capped. Combined with `signal` when both are given.
     */
    timeout?: number;
}

/**
 * Parameters that can be passed to the RandomUser API
 */
export interface RandomUserParams {
    /**
     * Determines the set of users to generate
     */
    seed?: string;
    /**
     * Number of results to return (default: 1)
     */
    results?: number | string;
    /**
     * Filter users by gender (male, female)
     */
    gender?: 'male' | 'female' | string;
    /**
     * Nationality filter
     */
    nat?: string | string[];
    /**
     * Request page number
     */
    page?: number | string;
    /**
     * Field inclusion filter
     */
    inc?: string | string[];
    /**
     * Field exclusion filter
     */
    exc?: string | string[];
    /**
     * Password configuration
     */
    password?: string;
    [key: string]: string | number | readonly string[] | undefined;
}

/**
 * Error thrown by the RandomUser API
 */
export interface RandomUserError extends Error {
    /**
     * One of `ABORT_ERROR`, `HTTP_ERROR`, `API_ERROR`, `PARSE_ERROR`, `PARAMS_ERROR` or `NETWORK_ERROR`,
     * or the code of the underlying system error (for example `ECONNREFUSED`)
     */
    code?: string;
    /**
     * HTTP status of the response, when one was received
     */
    status?: number;
}

/**
 * Response from the RandomUser API
 */
export interface IRandomUserResponse {
    results: Result[];
    info:    Info;
    error?:  string;
}

/**
 * Metadata about the request
 */
export interface Info {
    seed:    string;
    results: number;
    page:    number;
    version: string;
}

export interface Result {
    gender:     string;
    name:       Name;
    location:   Location;
    email:      string;
    login:      Login;
    dob:        Dob;
    registered: Dob;
    phone:      string;
    cell:       string;
    id:         ID;
    picture:    Picture;
    nat:        string;
}

export interface Dob {
    date: Date;
    age:  number;
}

export interface ID {
    name:  string;
    value: string;
}

export interface Location {
    street:      string;
    city:        string;
    state:       string;
    postcode:    string;
    coordinates: Coordinates;
    timezone:    Timezone;
}

export interface Coordinates {
    latitude:  string;
    longitude: string;
}

export interface Timezone {
    offset:      string;
    description: string;
}

export interface Login {
    uuid:     string;
    username: string;
    password: string;
    salt:     string;
    md5:      string;
    sha1:     string;
    sha256:   string;
}

export interface Name {
    title: string;
    first: string;
    last:  string;
}

export interface Picture {
    large:     string;
    medium:    string;
    thumbnail: string;
}
