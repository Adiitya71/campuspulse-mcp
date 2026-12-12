/**
 * The access token lives here, in a module variable: in memory only, never in localStorage or a cookie,
 * so a script injected into the page cannot read it from storage and a page reload drops it (the httpOnly
 * refresh cookie then fetches a new one). Everything that talks to the host backend asks for the header
 * through authHeader().
 */
let token: string | undefined;
export const setToken = (t: string | undefined): void => {
  token = t;
};
export const getToken = (): string | undefined => token;
export const authHeader = (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
