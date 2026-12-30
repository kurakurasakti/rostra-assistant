import { NextResponse } from "next/server"
import { withErrorHandler } from "@/lib/api-handler"
import { createClient } from "@/lib/supabase/server"
import { waServiceFetch } from "@/lib/wa-service"
import { normalizeWANumber } from "@/lib/whatsapp"

/**
 * Request a pairing code so WhatsApp can be linked from the phone it runs on.
 * `supported: false` means the deployed WA service predates /pair; the client then offers QR only.
 */
async function handlePOST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const body = (await request.json().catch(() => null)) as { whatsapp_number?: string } | null
  const phoneNumber = normalizeWANumber(String(body?.whatsapp_number ?? ""))
  if (!phoneNumber || !/^\d+$/.test(phoneNumber)) {
    return NextResponse.json({ error: "Nomor WhatsApp tidak valid." }, { status: 400 })
  }

  const waUrl = process.env.WA_SERVICE_URL?.replace(/\/$/, "")
  if (!waUrl) return NextResponse.json({ error: "WA_SERVICE_URL not configured" }, { status: 500 })

  const res = await waServiceFetch(`/session/${user.id}/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phoneNumber }),
  })
  if (res.status === 404) return NextResponse.json({ supported: false })

  const data = (await res.json().catch(() => null)) as { status?: string; code?: string } | null
  if (!res.ok || !data || (data.status !== "connected" && !data.code)) {
    console.error("[whatsapp/pair] WA service failed:", res.status, data)
    return NextResponse.json(
      { error: "WhatsApp belum memberi kode. Tunggu sebentar lalu coba lagi." },
      { status: 502 },
    )
  }
  return NextResponse.json({ supported: true, status: data.status, code: data.code })
}

export const POST = withErrorHandler("POST /api/whatsapp/pair", handlePOST)
