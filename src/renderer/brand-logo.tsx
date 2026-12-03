/** The OhMyFilm mark in a 280-unit square. */
export function BrandLogo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 280 280" aria-hidden="true" className="brand-logo">
      <BrandLogoArt />
    </svg>
  );
}

/** Shapes shared with image exports that embed the mark inside another SVG. */
export function BrandLogoArt() {
  return (
    <>
      <rect x="8" y="8" width="264" height="264" rx="60" fill="#191917" />
      <rect x="9" y="9" width="262" height="262" rx="59" fill="none" stroke="#443c31" strokeWidth="2" />
      <path d="M72 75h136v25H98v37h77v25H98v43H72z" fill="#f6eee1" />
      <path d="M183 165h25v40h-40v-25h15z" fill="#dc9c64" />
    </>
  );
}
