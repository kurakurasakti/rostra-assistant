export function AuthAmbientBg({
  aquaOpacity,
  cobaltOpacity,
}: {
  aquaOpacity: number
  cobaltOpacity: number
}) {
  return (
    <>
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(
            `<svg xmlns='http://www.w3.org/2000/svg' width='56' height='56'><g fill='none' stroke='#C9D8DA' stroke-width='1.4' stroke-linecap='round'><path d='M8 20c6-8 14-8 20 0'/><path d='M4 44c6-8 14-8 20 0'/><path d='M32 48c6-8 14-8 20 0'/><path d='M36 12c6-8 14-8 20 0'/></g></svg>`,
          )}")`,
          backgroundSize: "56px 56px",
          opacity: 0.28,
        }}
      />
      <div
        aria-hidden="true"
        className="animate-hero-glow absolute -top-24 -right-24 w-[520px] h-[520px] rounded-full pointer-events-none blur-3xl"
        style={{
          background: `radial-gradient(circle, rgba(131,206,208,${aquaOpacity}) 0%, rgba(131,206,208,0) 70%)`,
        }}
      />
      <div
        aria-hidden="true"
        className="animate-hero-glow absolute top-1/3 -left-32 w-[420px] h-[420px] rounded-full pointer-events-none blur-3xl"
        style={{
          background: `radial-gradient(circle, rgba(47,73,224,${cobaltOpacity}) 0%, rgba(47,73,224,0) 70%)`,
          animationDelay: "-6s",
        }}
      />
    </>
  )
}
