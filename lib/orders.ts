import type { SupabaseClient } from "@supabase/supabase-js"
import type { AppointmentForm, OrderStatus, PaymentStageForm } from "@/types"
import { APPOINTMENT_REMINDER_HOURS, PAYMENT_REMINDER_DAYS, pickReminderOffset } from "./scheduler"
import { normalizeWANumber } from "./whatsapp"

export interface OrderFormData {
  description: string
  totalPrice: number
  status: OrderStatus
  notes: string | null
  stages: PaymentStageForm[]
  appointments: AppointmentForm[]
}

interface SaveOrderInput {
  userId: string
  clientId: string
  /** Set when editing an existing order. */
  orderId?: string
  data: OrderFormData
}

type DbResult = { error: { message: string } | null }

function assertOk(res: DbResult, message: string) {
  if (res.error) {
    console.error("[orders]", message, res.error)
    throw new Error(message)
  }
}

export function parseRupiah(value: string): number {
  return Number(value.replace(/\D/g, ""))
}

/** UTC timestamp from the DB → YYYY-MM-DDTHH:mm in the user's own time zone, as pickers expect. */
export function toLocalDateTimeInput(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * Make the rows of `table` for this order match `rows`: update rows that already exist, insert new
 * ones, delete the rest. Rows keep their id, so columns the form does not send (`paid`, `paid_at`)
 * and the messages linked to a row survive an edit.
 */
async function syncChildren(
  supabase: SupabaseClient,
  table: "payment_stages" | "appointments",
  orderId: string,
  rows: { id?: string; values: Record<string, unknown>; insertOnly: Record<string, unknown> }[],
  message: string,
) {
  const existing = await supabase.from(table).select("id").eq("order_id", orderId)
  assertOk(existing, message)
  const existingIds = new Set((existing.data ?? []).map((r) => r.id as string))

  const updates = rows.filter((r) => r.id && existingIds.has(r.id))
  const inserts = rows.filter((r) => !r.id || !existingIds.has(r.id))
  const keptIds = new Set(updates.map((r) => r.id))
  const removedIds = [...existingIds].filter((id) => !keptIds.has(id))

  const results: DbResult[] = await Promise.all(
    updates.map((r) =>
      supabase
        .from(table)
        .update(r.values)
        .eq("id", r.id as string),
    ),
  )
  if (inserts.length > 0) {
    results.push(
      await supabase.from(table).insert(inserts.map((r) => ({ ...r.values, ...r.insertOnly }))),
    )
  }
  for (const res of results) assertOk(res, message)

  // Last, so a failed save never leaves the order with fewer rows than before.
  if (removedIds.length > 0) {
    assertOk(await supabase.from(table).delete().in("id", removedIds), message)
  }
}

/** Create or update an order with its payment stages and appointments. Throws on any failure. */
export async function saveOrder(
  supabase: SupabaseClient,
  { userId, clientId, orderId, data }: SaveOrderInput,
): Promise<string> {
  const orderValues = {
    description: data.description,
    total_price: data.totalPrice,
    status: data.status,
    notes: data.notes || null,
  }

  let id = orderId
  if (id) {
    const res = await supabase
      .from("orders")
      .update({ ...orderValues, updated_at: new Date().toISOString() })
      .eq("id", id)
    assertOk(res, "Gagal menyimpan pesanan.")
  } else {
    const res = await supabase
      .from("orders")
      .insert({ ...orderValues, user_id: userId, client_id: clientId })
      .select("id")
      .single()
    assertOk(res, "Gagal membuat pesanan.")
    id = res.data?.id as string
  }

  const savedId = id
  try {
    await syncChildren(
      supabase,
      "payment_stages",
      savedId,
      data.stages.map((s, i) => ({
        id: s.id,
        values: {
          name: s.name.trim(),
          amount: parseRupiah(s.amount),
          due_date: s.due_date,
          reminder_days_before: s.reminder_days_before,
          sort_order: i,
        },
        insertOnly: {
          order_id: savedId,
          user_id: userId,
          paid: s.paid ?? false,
          paid_at: s.paid ? new Date().toISOString() : null,
        },
      })),
      "Gagal menyimpan tahap pembayaran. Coba simpan lagi.",
    )
    await syncChildren(
      supabase,
      "appointments",
      savedId,
      data.appointments.map((a) => ({
        id: a.id,
        values: {
          title: a.title.trim(),
          scheduled_at: new Date(a.scheduled_at).toISOString(),
          location: a.location.trim() || null,
          reminder_hours_before: a.reminder_hours_before,
          notes: a.notes.trim() || null,
        },
        insertOnly: { order_id: savedId, user_id: userId, client_id: clientId },
      })),
      "Gagal menyimpan janji temu. Coba simpan lagi.",
    )
  } catch (err) {
    // A half-created order would be duplicated by the user's retry; stages cascade with it.
    if (!orderId) await supabase.from("orders").delete().eq("id", savedId)
    throw err
  }

  return savedId
}

// ─── Quick order: the one-page form used on phones ───────────────────────────

export interface QuickOrderForm {
  clientName: string
  whatsappNumber: string
  description: string
  totalPrice: string
  dpAmount: string
  dpPaid: boolean
  dpDueDate: string
  balanceDueDate: string
  fittingAt: string
}

export type QuickOrder = { clientName: string; whatsappNumber: string; order: OrderFormData }

function todayLocal(now: Date): string {
  return toLocalDateTimeInput(now.toISOString()).slice(0, 10)
}

/** Validate the quick form and expand it into a full order: DP, pelunasan and fitting. */
export function buildQuickOrder(
  form: QuickOrderForm,
  now: Date = new Date(),
): { ok: true; value: QuickOrder } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error })

  if (!form.clientName.trim()) return fail("Nama pelanggan wajib diisi.")
  const whatsappNumber = normalizeWANumber(form.whatsappNumber)
  if (!whatsappNumber) return fail("Nomor WhatsApp pelanggan tidak valid.")
  if (!form.description.trim()) return fail("Isi dulu apa yang dipesan.")

  const total = parseRupiah(form.totalPrice)
  if (total <= 0) return fail("Total harga wajib diisi.")
  const dp = parseRupiah(form.dpAmount)
  if (dp > total) return fail("DP tidak boleh lebih besar dari total harga.")
  if (dp > 0 && !form.dpPaid && !form.dpDueDate) return fail("Pilih batas bayar DP.")
  const balance = total - dp
  if (balance > 0 && !form.balanceDueDate) return fail("Pilih batas pelunasan.")
  if (form.fittingAt && new Date(form.fittingAt) <= now) return fail("Waktu fitting sudah lewat.")

  const stage = (name: string, amount: number, dueDate: string, paid: boolean) => ({
    tempId: name,
    name,
    amount: String(amount),
    due_date: dueDate,
    reminder_days_before: pickReminderOffset("payment", dueDate, PAYMENT_REMINDER_DAYS, now),
    paid,
  })

  const stages: PaymentStageForm[] = []
  if (dp > 0)
    stages.push(stage("DP", dp, form.dpPaid ? todayLocal(now) : form.dpDueDate, form.dpPaid))
  if (balance > 0) stages.push(stage("Pelunasan", balance, form.balanceDueDate, false))

  return {
    ok: true,
    value: {
      clientName: form.clientName.trim(),
      whatsappNumber,
      order: {
        description: form.description.trim(),
        totalPrice: total,
        status: "aktif",
        notes: null,
        stages,
        appointments: form.fittingAt
          ? [
              {
                tempId: "fitting",
                title: "Fitting",
                scheduled_at: form.fittingAt,
                location: "",
                reminder_hours_before: pickReminderOffset(
                  "appointment",
                  form.fittingAt,
                  APPOINTMENT_REMINDER_HOURS,
                  now,
                ),
                notes: "",
              },
            ]
          : [],
      },
    },
  }
}

/** Save a quick order, reusing the client when the WhatsApp number is already known. */
export async function saveQuickOrder(
  supabase: SupabaseClient,
  userId: string,
  quick: QuickOrder,
): Promise<{ orderId: string; clientId: string }> {
  const existing = await supabase
    .from("clients")
    .select("id")
    .eq("user_id", userId)
    .eq("whatsapp_number", quick.whatsappNumber)
    .limit(1)
  assertOk(existing, "Gagal memeriksa data pelanggan.")

  let clientId = existing.data?.[0]?.id as string | undefined
  if (!clientId) {
    const created = await supabase
      .from("clients")
      .insert({ user_id: userId, name: quick.clientName, whatsapp_number: quick.whatsappNumber })
      .select("id")
      .single()
    assertOk(created, "Gagal menyimpan pelanggan.")
    clientId = created.data?.id as string
  }

  const orderId = await saveOrder(supabase, { userId, clientId, data: quick.order })
  return { orderId, clientId }
}
