import { NextResponse } from "next/server"
import { withErrorHandler } from "@/lib/api-handler"
import { createClient } from "@/lib/supabase/server"
import { waServiceFetch } from "@/lib/wa-service"

async function handleGET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const waUrl = process.env.WA_SERVICE_URL?.replace(/\/$/, "")
  if (!waUrl) return NextResponse.json({ error: "WA_SERVICE_URL not configured" }, { status: 500 })

  const res = await waServiceFetch(`/session/${user.id}/qr`)
  if (!res.ok) {
    console.error("[whatsapp/qr] WA service failed:", res.status)
    return NextResponse.json({ error: "Layanan WhatsApp tidak merespons." }, { status: 502 })
  }
  const data = await res.json()
  return NextResponse.json(data)
}

export const GET = withErrorHandler("GET /api/whatsapp/qr", handleGET)
