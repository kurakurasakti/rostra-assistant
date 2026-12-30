import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  generateScheduledMessages,
  nextConfirmationAt,
  pickReminderOffset,
  withoutAlreadySent,
} from "@/lib/scheduler"
import { withoutEmptyLocation } from "@/lib/templates"
import type { Appointment, Client, MessageTemplate, Order, PaymentStage, Profile } from "@/types"

const NOW = new Date("2027-01-04T03:00:00Z") // 10:00 WIB
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

const order = (status: Order["status"]) =>
  ({ id: "o", user_id: "u", description: "Kebaya", total_price: 100, status }) as Order
const client = { id: "c", name: "Siti", whatsapp_number: "628123456789" } as Client
const profile = { business_name: "Butik" } as Profile
const stage = (id: string, paid: boolean) =>
  ({
    id,
    name: id,
    amount: 50,
    due_date: "2027-01-10",
    paid,
    reminder_days_before: 3,
  }) as PaymentStage
const appt = {
  id: "a",
  title: "Fitting",
  scheduled_at: "2027-01-08T07:00:00Z",
  reminder_hours_before: 24,
  location: null,
} as Appointment
const templates = ["konfirmasi_pesanan", "pengingat_pembayaran", "pengingat_janji_temu"].map(
  (type) => ({ type, body: "Halo {{client_name}}\n- Lokasi: {{location}}\nSampai jumpa" }),
) as MessageTemplate[]

const generate = (status: Order["status"], confirmationAt?: Date | null) =>
  generateScheduledMessages(
    order(status),
    client,
    profile,
    [stage("dp", true), stage("lunas", false)],
    [appt],
    templates,
    confirmationAt,
  )

describe("generateScheduledMessages", () => {
  it("schedules confirmation, unpaid stages and appointments for an active order", () => {
    const messages = generate("aktif")
    expect(messages.map((m) => [m.message_type, m.payment_stage_id, m.scheduled_at])).toEqual([
      ["konfirmasi_pesanan", null, "2027-01-04T03:05:00.000Z"],
      ["pengingat_pembayaran", "lunas", "2027-01-07T02:00:00.000Z"],
      ["pengingat_janji_temu", null, "2027-01-07T07:00:00.000Z"],
    ])
    expect(messages[2].message_body).toBe("Halo Siti\nSampai jumpa")
  })

  it.each(["selesai", "dibatalkan"] as const)("schedules nothing for a %s order", (status) => {
    expect(generate(status)).toEqual([])
  })

  it("leaves out the confirmation when told to", () => {
    expect(generate("aktif", null).map((m) => m.message_type)).not.toContain("konfirmasi_pesanan")
  })
})

describe("rescheduling an edited order", () => {
  const row = (status: "menunggu" | "terkirim" | "dibatalkan") => ({
    message_type: "konfirmasi_pesanan",
    payment_stage_id: null,
    appointment_id: null,
    scheduled_at: "2027-01-04T03:02:00+00:00",
    status,
  })

  it("confirms an order once", () => {
    expect(nextConfirmationAt([])?.toISOString()).toBe("2027-01-04T03:05:00.000Z")
    expect(nextConfirmationAt([row("menunggu")])?.toISOString()).toBe("2027-01-04T03:02:00.000Z")
    expect(nextConfirmationAt([row("terkirim")])).toBeNull()
    expect(nextConfirmationAt([row("dibatalkan")])).toBeNull()
  })

  it("does not repeat a reminder that was already sent early", () => {
    const sent = {
      ...row("terkirim"),
      message_type: "pengingat_pembayaran",
      payment_stage_id: "lunas",
      scheduled_at: "2027-01-07T02:00:00+00:00",
    }
    const left = withoutAlreadySent(generate("aktif", null), [sent])
    expect(left.map((m) => m.message_type)).toEqual(["pengingat_janji_temu"])
  })
})

describe("pickReminderOffset", () => {
  it("picks the earliest reminder that is still ahead", () => {
    const days = (due: string) => pickReminderOffset("payment", due, [3, 1, 0])
    expect(days("2027-01-10")).toBe(3)
    expect(days("2027-01-06")).toBe(1)
    expect(days("2027-01-05")).toBe(0)
    expect(days("2027-01-04")).toBe(0)
    expect(pickReminderOffset("appointment", "2027-01-04T08:00:00Z", [24, 3, 1])).toBe(3)
  })
})

describe("withoutEmptyLocation", () => {
  it("only drops a line that is just the location", () => {
    const body = "- Waktu: x\n- Lokasi: {{location}}\n\nDatang ke {{location}} ya"
    expect(withoutEmptyLocation(body, null)).toBe("- Waktu: x\n\nDatang ke {{location}} ya")
    expect(withoutEmptyLocation(body, "Toko")).toBe(body)
  })
})
