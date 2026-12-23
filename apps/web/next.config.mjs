// NEXT_PUBLIC_* values are inlined into the browser bundle at BUILD time. If a hosted build
// (Netlify sets NETLIFY=true; local builds are unaffected) forgets NEXT_PUBLIC_API_URL, the site would silently call
// http://localhost:4000 from every visitor's browser, so fail the build instead.
if (process.env.NETLIFY === "true" && !process.env.NEXT_PUBLIC_API_URL) {
  throw new Error("NEXT_PUBLIC_API_URL must be set for a hosted build (the public URL of the API, no trailing slash).");
}

/** @type {import('next').NextConfig} */
export default { reactStrictMode: true, devIndicators: false };
