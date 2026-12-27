/** Nothing from elsewhere is loaded, and no other site can show the pages in a frame. */
const POLICY = [
  "default-src 'self'",
  // Menus and dialogs bring their own.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "object-src 'none'",
  // The page says itself which path it is served under.
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** For the pages of the admin app and their files, whoever serves them. */
export const PAGE_HEADERS = {
  "content-security-policy": POLICY,
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
} as const;
