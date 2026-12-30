"use client"

import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react"
import Link from "next/link"
import { useState } from "react"
import { toast } from "sonner"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiFetch } from "@/lib/api-client"
import { buildQuickOrder, parseRupiah, type QuickOrderForm, saveQuickOrder } from "@/lib/orders"
import { createClient } from "@/lib/supabase/client"
import { formatRupiah, formatRupiahInput } from "@/lib/templates"
import { cn } from "@/lib/utils"
import type { ScheduledMessage } from "@/types"

const EMPTY: QuickOrderForm = {
  clientName: "",
  whatsappNumber: "",
  description: "",
  totalPrice: "",
  dpAmount: "",
  dpPaid: false,
  dpDueDate: "",
  balanceDueDate: "",
  fittingAt: "",
}

const MESSAGE_LABEL: Record<string, string> = {
  konfirmasi_pesanan: "Konfirmasi pesanan",
  pengingat_pembayaran: "Pengingat pembayaran",
  pengingat_janji_temu: "Pengingat fitting",
}

interface Saved {
  orderId: string
  clientId: string
  clientName: string
  messages: ScheduledMessage[]
  scheduleError: string | null
}

function formatWhen(iso: string): string {
  const text = new Date(iso).toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })
  return `${text} WIB`
}

/** One-page order entry: client, price, DP and fitting. Then shows the messages it scheduled. */
export default function QuickOrder({ waConnected }: { waConnected: boolean }) {
  const [form, setForm] = useState(EMPTY)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<Saved | null>(null)

  const set = <K extends keyof QuickOrderForm>(key: K, value: QuickOrderForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }))

  const total = parseRupiah(form.totalPrice)
  const dp = parseRupiah(form.dpAmount)
  const balance = total - dp

  async function schedule(orderId: string) {
    const { ok, data, error } = await apiFetch<{ messages: ScheduledMessage[] }>(
      "/api/schedules/generate",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order_id: orderId }),
      },
      "Gagal menjadwalkan pengingat.",
    )
    const messages = ok
      ? [...data.messages].sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at))
      : []
    return { messages, scheduleError: ok ? null : error }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const built = buildQuickOrder(form)
    if (!built.ok) {
      toast.error(built.error)
      return
    }

    setSaving(true)
    try {
      const supabase = createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) throw new Error("Sesi berakhir. Silakan masuk lagi.")
      const ids = await saveQuickOrder(supabase, user.id, built.value)
      const result = await schedule(ids.orderId)
      setSaved({ ...ids, clientName: built.value.clientName, ...result })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan pesanan.")
    } finally {
      setSaving(false)
    }
  }

  async function retrySchedule() {
    if (!saved) return
    setSaving(true)
    const result = await schedule(saved.orderId)
    setSaved({ ...saved, ...result })
    setSaving(false)
  }

  async function cancelMessage(id: string) {
    const { error } = await createClient()
      .from("scheduled_messages")
      .update({ status: "dibatalkan" })
      .eq("id", id)
    if (error) {
      toast.error("Gagal membatalkan pesan.")
      return
    }
    setSaved((s) => s && { ...s, messages: s.messages.filter((m) => m.id !== id) })
    toast.success("Pesan dibatalkan.")
  }

  if (saved) {
    return (
      <div className="space-y-5" data-testid="quick-order-result">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
          <div>
            <h2 className="font-display text-lg font-medium text-foreground">
              Pesanan {saved.clientName} tersimpan
            </h2>
            {!saved.scheduleError && (
              <p className="mt-1 text-sm text-muted-foreground">
                {saved.messages.length > 0
                  ? "Glim akan mengirim pesan ini lewat WhatsApp kamu:"
                  : "Tidak ada pesan otomatis yang dijadwalkan."}
              </p>
            )}
          </div>
        </div>

        {saved.scheduleError && (
          <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4">
            <p className="text-sm text-destructive">Pengingat belum jalan. {saved.scheduleError}</p>
            <Button
              type="button"
              variant="outline"
              className="h-10"
              disabled={saving}
              onClick={retrySchedule}
            >
              Coba lagi
            </Button>
          </div>
        )}

        {!waConnected && saved.messages.length > 0 && (
          <p className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-700 dark:text-amber-400">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>
              WhatsApp belum terhubung. Pesan yang jadwalnya tiba sebelum terhubung tidak akan
              terkirim.
            </span>
          </p>
        )}

        {saved.messages.length > 0 && (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {saved.messages.map((m) => (
              <li key={m.id} className="space-y-1 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {MESSAGE_LABEL[m.message_type] ?? m.message_type}
                    </p>
                    <p className="text-sm text-muted-foreground">{formatWhen(m.scheduled_at)}</p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-10 text-destructive"
                    onClick={() => cancelMessage(m.id)}
                  >
                    Batalkan
                  </Button>
                </div>
                <p className="whitespace-pre-line text-sm text-muted-foreground">
                  {m.message_body}
                </p>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Link href="/dashboard" className={cn(buttonVariants(), "h-11 w-full sm:w-auto sm:px-6")}>
            Ke dashboard
          </Link>
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full sm:w-auto sm:px-6"
            onClick={() => {
              setForm(EMPTY)
              setSaved(null)
            }}
          >
            Catat pesanan lain
          </Button>
        </div>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      <Field id="qo-name" label="Nama pelanggan">
        <Input
          id="qo-name"
          value={form.clientName}
          onChange={(e) => set("clientName", e.target.value)}
          placeholder="Siti Rahayu"
          className="h-11"
        />
      </Field>
      <Field id="qo-wa" label="Nomor WhatsApp pelanggan">
        <Input
          id="qo-wa"
          type="tel"
          inputMode="tel"
          value={form.whatsappNumber}
          onChange={(e) => set("whatsappNumber", e.target.value)}
          placeholder="08123456789"
          className="h-11"
        />
      </Field>
      <Field id="qo-desc" label="Pesanan">
        <Input
          id="qo-desc"
          value={form.description}
          onChange={(e) => set("description", e.target.value)}
          placeholder="Kebaya wisuda, 1 pcs"
          className="h-11"
        />
      </Field>
      <Field id="qo-total" label="Total harga (Rp)">
        <Input
          id="qo-total"
          inputMode="numeric"
          value={form.totalPrice}
          onChange={(e) => set("totalPrice", formatRupiahInput(e.target.value))}
          placeholder="1.500.000"
          className="h-11"
        />
      </Field>
      <Field id="qo-dp" label="DP (Rp)" hint="Kosongkan kalau tidak pakai DP.">
        <Input
          id="qo-dp"
          inputMode="numeric"
          value={form.dpAmount}
          onChange={(e) => set("dpAmount", formatRupiahInput(e.target.value))}
          placeholder="500.000"
          className="h-11"
        />
      </Field>
      {dp > 0 && (
        <>
          <label className="flex min-h-11 items-center gap-3 text-sm text-foreground">
            <input
              type="checkbox"
              checked={form.dpPaid}
              onChange={(e) => set("dpPaid", e.target.checked)}
              className="h-5 w-5 accent-primary"
            />
            DP sudah dibayar
          </label>
          {!form.dpPaid && (
            <Field id="qo-dp-due" label="Batas bayar DP">
              <Input
                id="qo-dp-due"
                type="date"
                value={form.dpDueDate}
                onChange={(e) => set("dpDueDate", e.target.value)}
                className="h-11"
              />
            </Field>
          )}
        </>
      )}
      {balance > 0 && (
        <Field
          id="qo-balance-due"
          label="Batas pelunasan"
          hint={dp > 0 ? `Sisa Rp ${formatRupiah(balance)}` : undefined}
        >
          <Input
            id="qo-balance-due"
            type="date"
            value={form.balanceDueDate}
            onChange={(e) => set("balanceDueDate", e.target.value)}
            className="h-11"
          />
        </Field>
      )}
      <Field id="qo-fitting" label="Jadwal fitting" hint="Kosongkan kalau belum ada jadwal.">
        <Input
          id="qo-fitting"
          type="datetime-local"
          value={form.fittingAt}
          onChange={(e) => set("fittingAt", e.target.value)}
          className="h-11"
        />
      </Field>

      <div className="space-y-2">
        <Button type="submit" className="h-11 w-full" disabled={saving}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {saving ? "Menyimpan..." : "Simpan dan jadwalkan pengingat"}
        </Button>
        <p className="text-sm text-muted-foreground">
          Pelanggan menerima konfirmasi sekitar 5 menit setelah disimpan. Kamu bisa melihat dan
          membatalkan tiap pesan di layar berikutnya.
        </p>
      </div>
    </form>
  )
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string
  label: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}
