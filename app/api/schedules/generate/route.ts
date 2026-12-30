import { NextResponse } from "next/server"
import { withErrorHandler } from "@/lib/api-handler"
import {
  generateScheduledMessages,
  nextConfirmationAt,
  withoutAlreadySent,
} from "@/lib/scheduler"
import { createClient } from "@/lib/supabase/server"

/** Rebuild an order's pending messages from its current state. Safe to call repeatedly. */
async function handlePOST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const body = (await request.json()) as { order_id: string }
  if (!body.order_id) return NextResponse.json({ error: "order_id required" }, { status: 400 })

  const [orderRes, profileRes, templatesRes, existingRes] = await Promise.all([
    supabase
      .from("orders")
      .select("*, payment_stages(*), appointments(*), clients(*)")
      .eq("id", body.order_id)
      .eq("user_id", user.id)
      .single(),
    supabase.from("profiles").select("*").eq("id", user.id).single(),
    supabase.from("message_templates").select("*").eq("user_id", user.id),
    supabase
      .from("scheduled_messages")
      .select("message_type, payment_stage_id, appointment_id, scheduled_at, status")
      .eq("order_id", body.order_id)
      .eq("user_id", user.id),
  ])

  if (!orderRes.data || !profileRes.data) {
    return NextResponse.json({ error: "Pesanan tidak ditemukan." }, { status: 404 })
  }
  // Without these we could repeat messages or schedule none while reporting success
  if (existingRes.error || templatesRes.error) {
    console.error("[schedules/generate] load failed:", existingRes.error ?? templatesRes.error)
    return NextResponse.json({ error: "Gagal memuat jadwal pesan." }, { status: 500 })
  }

  const { error: cancelError } = await supabase
    .from("scheduled_messages")
    .update({ status: "dibatalkan" })
    .eq("order_id", body.order_id)
    .eq("user_id", user.id)
    .eq("status", "menunggu")
  if (cancelError) {
    console.error("[schedules/generate] cancel failed:", cancelError)
    return NextResponse.json({ error: "Gagal membatalkan jadwal lama." }, { status: 500 })
  }

  const { payment_stages: stages, appointments, clients: client, ...order } = orderRes.data

  const existing = existingRes.data ?? []
  const generated = generateScheduledMessages(
    order,
    client,
    profileRes.data,
    stages ?? [],
    appointments ?? [],
    templatesRes.data ?? [],
    nextConfirmationAt(existing),
  )
  const messages = withoutAlreadySent(generated, existing)

  if (messages.length === 0) {
    return NextResponse.json({ count: 0, messages: [] })
  }

  const { data: inserted, error } = await supabase
    .from("scheduled_messages")
    .insert(messages)
    .select()

  if (error) {
    console.error("[schedules/generate] insert failed:", error)
    return NextResponse.json({ error: "Gagal menjadwalkan pengingat." }, { status: 500 })
  }

  return NextResponse.json({ count: inserted?.length ?? 0, messages: inserted })
}

export const POST = withErrorHandler("POST /api/schedules/generate", handlePOST)
