/** Serve the icon at /favicon.ico (browsers request this path by default). */
export function GET() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="#0b1220"/>
  <circle cx="16" cy="16" r="3" fill="#38bdf8"/>
  <path d="M16 4a12 12 0 0 1 8.5 3.5l-2.8 2.8A8 8 0 0 0 16 8Z" fill="#38bdf8"/>
  <path d="M16 28a12 12 0 0 1-8.5-3.5l2.8-2.8A8 8 0 0 0 16 24Z" fill="#34d399"/>
  <path d="M28 16a12 12 0 0 1-3.5 8.5l-2.8-2.8A8 8 0 0 0 24 16Z" fill="#fbbf24"/>
  <path d="M4 16a12 12 0 0 1 3.5-8.5l2.8 2.8A8 8 0 0 0 8 16Z" fill="#f87171"/>
</svg>`;
  return new Response(svg, {
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' },
  });
}
