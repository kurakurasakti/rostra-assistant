import type { SupabaseClient } from "@supabase/supabase-js"
import { describe, expect, it } from "vitest"
import {
  buildQuickOrder,
  type OrderFormData,
  type QuickOrderForm,
  saveOrder,
  saveQuickOrder,
  toLocalDateTimeInput,
} from "@/lib/orders"

type Row = Record<string, unknown>

/** In-memory stand-in for the few supabase-js calls lib/orders makes. */
function fakeDb(tables: Record<string, Row[]>, failOn?: string) {
  let nextId = 1
  const from = (table: string) => {
    tables[table] ??= []
    let op = "select"
    let payload: Row | Row[] = {}
    const filters: ((r: Row) => boolean)[] = []
    const run = () => {
      if (failOn === `${table}.${op}`) return { data: null, error: { message: "boom" } }
      const hit = (r: Row) => filters.every((f) => f(r))
      if (op === "insert") {
        const rows = [payload].flat().map((r) => ({ id: `${table}-${nextId++}`, ...r }))
        tables[table].push(...rows)
        return { data: rows, error: null }
      }
      if (op === "update") for (const r of tables[table].filter(hit)) Object.assign(r, payload)
      if (op === "delete") tables[table] = tables[table].filter((r) => !hit(r))
      return { data: tables[table].filter(hit), error: null }
    }
    const begin = (nextOp: string, nextPayload: Row | Row[] = {}) => {
      op = nextOp
      payload = nextPayload
      return q
    }
    const where = (filter: (r: Row) => boolean) => {
      filters.push(filter)
      return q
    }
    const q = {
      select: () => q,
      insert: (p: Row | Row[]) => begin("insert", p),
      update: (p: Row) => begin("update", p),
      delete: () => begin("delete"),
      eq: (k: string, v: unknown) => where((r) => r[k] === v),
      in: (k: string, v: unknown[]) => where((r) => v.includes(r[k])),
      limit: () => q,
      single: async () => {
        const res = run()
        return { ...res, data: res.data?.[0] ?? null }
      },
      // biome-ignore lint/suspicious/noThenProperty: supabase query builders are thenable
      then: (resolve: (v: unknown) => void) => resolve(run()),
    }
    return q
  }
  return { tables, client: { from } as unknown as SupabaseClient }
}

const stage = (id: string | undefined, name: string) => ({
  tempId: id ?? name,
  id,
  name,
  amount: "1.500.000",
  due_date: "2027-01-10",
  reminder_days_before: 3,
})
const data = (over: Partial<OrderFormData>): OrderFormData => ({
  description: "Kebaya",
  totalPrice: 3_000_000,
  status: "aktif",
  notes: null,
  stages: [],
  appointments: [],
  ...over,
})

describe("saveOrder", () => {
  const seed = () => ({
    orders: [{ id: "o1", status: "aktif" }],
    payment_stages: [
      { id: "s1", order_id: "o1", name: "DP", paid: true, paid_at: "2027-01-01" },
      { id: "s2", order_id: "o1", name: "Tahap 2", paid: false },
    ],
    appointments: [{ id: "a1", order_id: "o1", title: "Fitting" }],
  })

  it("keeps paid stages paid, adds new ones and removes deleted ones", async () => {
    const db = fakeDb(seed())
    await saveOrder(db.client, {
      userId: "u",
      clientId: "c",
      orderId: "o1",
      data: data({ stages: [stage("s1", "DP baru"), stage(undefined, "Pelunasan")] }),
    })
    expect(db.tables.payment_stages).toMatchObject([
      { id: "s1", name: "DP baru", amount: 1_500_000, paid: true, paid_at: "2027-01-01" },
      { name: "Pelunasan", paid: false, order_id: "o1", user_id: "u" },
    ])
    expect(db.tables.appointments).toEqual([])
  })

  it("does not move an appointment that is opened and saved unchanged", async () => {
    const db = fakeDb(seed())
    const original = "2027-01-08T07:00:00+00:00"
    await saveOrder(db.client, {
      userId: "u",
      clientId: "c",
      orderId: "o1",
      data: data({
        appointments: [
          {
            tempId: "a1",
            id: "a1",
            title: "Fitting",
            scheduled_at: toLocalDateTimeInput(original),
            location: "",
            reminder_hours_before: 24,
            notes: "",
          },
        ],
      }),
    })
    expect(db.tables.appointments).toHaveLength(1)
    expect(db.tables.appointments[0]).toMatchObject({
      id: "a1",
      scheduled_at: "2027-01-08T07:00:00.000Z",
    })
  })

  it("removes a new order whose stages could not be saved", async () => {
    const db = fakeDb({ orders: [] }, "payment_stages.insert")
    await expect(
      saveOrder(db.client, {
        userId: "u",
        clientId: "c",
        data: data({ stages: [stage(undefined, "DP")] }),
      }),
    ).rejects.toThrow("Gagal menyimpan tahap pembayaran")
    expect(db.tables.orders).toEqual([])
  })
})

describe("quick order", () => {
  const now = new Date("2027-01-04T03:00:00Z")
  const form: QuickOrderForm = {
    clientName: "Siti",
    whatsappNumber: "0812-3456-789",
    description: "Kebaya",
    totalPrice: "1.500.000",
    dpAmount: "500.000",
    dpPaid: true,
    dpDueDate: "",
    balanceDueDate: "2027-01-20",
    fittingAt: "2027-01-12T14:00",
  }

  it("expands into DP, pelunasan and fitting", () => {
    const built = buildQuickOrder(form, now)
    if (!built.ok) throw new Error(built.error)
    expect(built.value.whatsappNumber).toBe("628123456789")
    expect(built.value.order.stages).toMatchObject([
      { name: "DP", amount: "500000", paid: true, due_date: "2027-01-04" },
      { name: "Pelunasan", amount: "1000000", paid: false, reminder_days_before: 3 },
    ])
    expect(built.value.order.appointments).toHaveLength(1)
  })

  it.each([
    [{ whatsappNumber: "12" }, "Nomor WhatsApp"],
    [{ dpAmount: "2.000.000" }, "DP tidak boleh"],
    [{ dpPaid: false }, "batas bayar DP"],
    [{ balanceDueDate: "" }, "batas pelunasan"],
    [{ fittingAt: "2027-01-01T10:00" }, "fitting sudah lewat"],
  ])("rejects %o", (over, message) => {
    const built = buildQuickOrder({ ...form, ...over }, now)
    expect(built.ok ? "" : built.error).toContain(message)
  })

  it("reuses a client with the same number", async () => {
    const built = buildQuickOrder(form, now)
    if (!built.ok) throw new Error(built.error)
    const db = fakeDb({ clients: [{ id: "c9", user_id: "u", whatsapp_number: "628123456789" }] })
    const saved = await saveQuickOrder(db.client, "u", built.value)
    expect(saved.clientId).toBe("c9")
    expect(db.tables.clients).toHaveLength(1)
    expect(db.tables.payment_stages.map((s) => s.paid)).toEqual([true, false])
  })
})
