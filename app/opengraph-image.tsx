import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { ImageResponse } from "next/og"

export const alt = "Glim Assistant — AI WhatsApp untuk Bisnis Indonesia"
export const size = { width: 1200, height: 630 }
export const contentType = "image/png"

async function svgDataUri(file: string) {
  const svg = await readFile(join(process.cwd(), "public", "assets", file), "utf8")
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`
}

export default async function OgImage() {
  const lockup = await svgDataUri("logo-lockup-dark.svg")
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding: "80px",
        background: "#0d1117",
      }}
    >
      {/* biome-ignore lint/performance/noImgElement: satori renders plain img */}
      <img
        src={lockup}
        alt="Glim assistant"
        width={Math.round(64 * (1047.2 / 120))}
        height={64}
        style={{ marginBottom: "48px" }}
      />
      <div
        style={{
          color: "#fff",
          fontSize: "64px",
          fontWeight: 700,
          lineHeight: 1.15,
          letterSpacing: "-1px",
          maxWidth: "900px",
        }}
      >
        Biar AI yang jaga WhatsApp kamu.
      </div>
      <div
        style={{
          color: "rgba(255,255,255,0.75)",
          fontSize: "30px",
          marginTop: "28px",
          maxWidth: "820px",
          lineHeight: 1.4,
        }}
      >
        Balas pesan dengan gaya bicaramu. Pengingat pembayaran otomatis. Untuk bisnis jasa
        Indonesia.
      </div>
      <div
        style={{
          position: "absolute",
          right: 0,
          bottom: 0,
          width: "14px",
          height: "100%",
          background: "#83ced0",
        }}
      />
    </div>,
    { ...size },
  )
}
