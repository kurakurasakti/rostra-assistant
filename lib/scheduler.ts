import { format } from "date-fns"
import { toZonedTime } from "date-fns-tz"
import type {
  Appointment,
  Client,
  MessageStatus,
  MessageTemplate,
  Order,
  PaymentStage,
  Profile,
  ScheduledMessage,
} from "@/types"
import { formatRupiah, interpolateTemplate, withoutEmptyLocation } from "./templates"

const TZ = "Asia/Jakarta"

type ScheduledMessageInsert = {
  user_id: string
  order_id: string
  client_id: string
  payment_stage_id: string | null
  appointment_id: string | null
  message_type: string
  whatsapp_number: string
  message_body: string
  scheduled_at: string
  status: MessageStatus
}

function formatWIB(date: Date): string {
  const zoned = toZonedTime(date, TZ)
  return format(zoned, "d MMM yyyy, HH:mm") + " WIB"
}

function makePaymentReminderDate(dueDate: string, daysBefore: number): Date {
  // due_date is YYYY-MM-DD; remind at 09:00 WIB regardless of the runtime's own time zone
  const d = new Date(`${dueDate}T09:00:00+07:00`)
  return new Date(d.getTime() - daysBefore * 24 * 60 * 60 * 1000)
}

function makeAppointmentReminderDate(scheduledAt: string, hoursBefore: number): Date {
  return new Date(new Date(scheduledAt).getTime() - hoursBefore * 60 * 60 * 1000)
}

export const PAYMENT_REMINDER_DAYS = [3, 1, 0]
export const APPOINTMENT_REMINDER_HOURS = [24, 3, 1]

/**
 * Earliest reminder that is still in the future, so an order recorded close to its deadline still
 * gets one. Falls back to the shortest offset, for which the scheduler then creates no message.
 */
export function pickReminderOffset(
  kind: "payment" | "appointment",
  date: string,
  offsets: number[],
  now: Date = new Date(),
): number {
  const reminderDate = kind === "payment" ? makePaymentReminderDate : makeAppointmentReminderDate
  return offsets.find((o) => reminderDate(date, o) > now) ?? offsets[offsets.length - 1]
}

export function generateScheduledMessages(
  order: Order,
  client: Client,
  profile: Profile,
  stages: PaymentStage[],
  appointments: Appointment[],
  templates: MessageTemplate[],
  /** When to send the order confirmation; null when the customer must not get one (again). */
  confirmationAt: Date | null = new Date(Date.now() + 5 * 60 * 1000),
): ScheduledMessageInsert[] {
  // Finished and cancelled orders never message the customer
  if (order.status !== "aktif") return []

  const now = new Date()
  const result: ScheduledMessageInsert[] = []

  const getTemplate = (type: string) =>
    templates.find((t) => t.type === type && !t.is_default) ??
    templates.find((t) => t.type === type)

  const baseVars = {
    client_name: client.name,
    business_name: profile.business_name,
    order_description: order.description,
    total_price: formatRupiah(order.total_price),
  }

  // 1. Konfirmasi pesanan
  const konfTpl = getTemplate("konfirmasi_pesanan")
  if (konfTpl && confirmationAt) {
    result.push({
      user_id: order.user_id,
      order_id: order.id,
      client_id: client.id,
      payment_stage_id: null,
      appointment_id: null,
      message_type: "konfirmasi_pesanan",
      whatsapp_number: client.whatsapp_number,
      message_body: interpolateTemplate(konfTpl.body, baseVars),
      scheduled_at: confirmationAt.toISOString(),
      status: "menunggu",
    })
  }

  // 2. Payment reminders
  const payTpl = getTemplate("pengingat_pembayaran")
  if (payTpl) {
    for (const stage of stages) {
      if (stage.paid) continue
      const scheduledAt = makePaymentReminderDate(stage.due_date, stage.reminder_days_before)
      if (scheduledAt <= now) continue

      const vars = {
        ...baseVars,
        stage_name: stage.name,
        amount: formatRupiah(stage.amount),
        due_date: format(new Date(stage.due_date + "T00:00:00"), "d MMM yyyy"),
      }

      result.push({
        user_id: order.user_id,
        order_id: order.id,
        client_id: client.id,
        payment_stage_id: stage.id,
        appointment_id: null,
        message_type: "pengingat_pembayaran",
        whatsapp_number: client.whatsapp_number,
        message_body: interpolateTemplate(payTpl.body, vars),
        scheduled_at: scheduledAt.toISOString(),
        status: "menunggu",
      })
    }
  }

  // 3. Appointment reminders
  const apptTpl = getTemplate("pengingat_janji_temu")
  if (apptTpl) {
    for (const appt of appointments) {
      const apptTime = new Date(appt.scheduled_at)
      const scheduledAt = makeAppointmentReminderDate(appt.scheduled_at, appt.reminder_hours_before)
      if (scheduledAt <= now) continue

      const vars = {
        ...baseVars,
        appointment_title: appt.title,
        scheduled_date: formatWIB(apptTime),
        location: appt.location ?? "",
      }

      result.push({
        user_id: order.user_id,
        order_id: order.id,
        client_id: client.id,
        payment_stage_id: null,
        appointment_id: appt.id,
        message_type: "pengingat_janji_temu",
        whatsapp_number: client.whatsapp_number,
        message_body: interpolateTemplate(withoutEmptyLocation(apptTpl.body, appt.location), vars),
        scheduled_at: scheduledAt.toISOString(),
        status: "menunggu",
      })
    }
  }

  return result
}

type ExistingMessage = Pick<
  ScheduledMessage,
  "message_type" | "payment_stage_id" | "appointment_id" | "scheduled_at" | "status"
>

/**
 * When to send the order confirmation, given what is already scheduled for the order: a new order
 * gets one, a pending one keeps its time, and one that was sent or cancelled is never repeated.
 */
export function nextConfirmationAt(
  existing: ExistingMessage[],
  now: Date = new Date(),
): Date | null {
  const confirmations = existing.filter((m) => m.message_type === "konfirmasi_pesanan")
  if (confirmations.length === 0) return new Date(now.getTime() + 5 * 60 * 1000)
  const pending = confirmations.find((m) => m.status === "menunggu")
  return pending ? new Date(pending.scheduled_at) : null
}

/** Drop reminders the customer already received for the same stage/appointment and time. */
export function withoutAlreadySent(
  messages: ScheduledMessageInsert[],
  existing: ExistingMessage[],
): ScheduledMessageInsert[] {
  const key = (m: Omit<ExistingMessage, "status">) =>
    [m.message_type, m.payment_stage_id, m.appointment_id, Date.parse(m.scheduled_at)].join("|")
  const sent = new Set(existing.filter((m) => m.status === "terkirim").map(key))
  return messages.filter((m) => m.message_type === "konfirmasi_pesanan" || !sent.has(key(m)))
}
