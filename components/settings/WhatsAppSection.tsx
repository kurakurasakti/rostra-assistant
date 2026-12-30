"use client"

import { Bell, CheckCircle2, Link2, Link2Off, Loader2 } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import WhatsAppConnect from "@/components/whatsapp/WhatsAppConnect"
import { apiFetch } from "@/lib/api-client"
import { createClient } from "@/lib/supabase/client"

type WaStep = "checking" | "idle" | "connected"

export default function WhatsAppSection({
  initialNotificationNumber,
  onNotificationSaved,
  onConnected,
}: {
  initialNotificationNumber?: string | null
  onNotificationSaved?: (number: string | null) => void
  onConnected?: () => void
}) {
  const [waStep, setWaStep] = useState<WaStep>("checking")
  const [connectedNumber, setConnectedNumber] = useState("")
  const [notificationNumber, setNotificationNumber] = useState(initialNotificationNumber ?? "")
  const [savingNotif, setSavingNotif] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)

  useEffect(() => {
    fetch("/api/whatsapp/status")
      .then((r) => r.json())
      .then((d) => {
        if (d.connected) {
          setConnectedNumber(d.number ?? "")
          setWaStep("connected")
        } else {
          setWaStep("idle")
        }
      })
      .catch(() => setWaStep("idle"))
  }, [])

  async function handleDisconnect() {
    setDisconnecting(true)
    const { ok, error } = await apiFetch(
      "/api/whatsapp/disconnect",
      { method: "POST" },
      "Gagal memutus koneksi.",
    )
    if (ok) {
      setWaStep("idle")
      setConnectedNumber("")
      toast.success("WhatsApp diputus.")
    } else {
      toast.error(error)
    }
    setDisconnecting(false)
  }

  async function handleSaveNotification() {
    setSavingNotif(true)
    const supabase = createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) {
      setSavingNotif(false)
      return
    }

    const { error } = await supabase
      .from("profiles")
      .update({ notification_wa_number: notificationNumber.trim() || null })
      .eq("id", user.id)

    if (error) toast.error("Gagal menyimpan.")
    else {
      toast.success("Nomor notifikasi disimpan.")
      onNotificationSaved?.(notificationNumber.trim() || null)
    }
    setSavingNotif(false)
  }

  return (
    <div className="space-y-6">
      {/* Connect section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display font-semibold text-sm">Koneksi WhatsApp</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Hubungkan nomor WhatsApp bisnis dengan kode atau QR.
            </p>
          </div>
          {waStep === "connected" ? (
            <Link2 className="w-4 h-4 text-emerald-500" />
          ) : (
            <Link2Off className="w-4 h-4 text-muted-foreground" />
          )}
        </div>

        {waStep === "checking" && (
          <div className="space-y-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-9 w-28" />
          </div>
        )}

        {waStep === "idle" && (
          <WhatsAppConnect
            onConnected={(number) => {
              setConnectedNumber(number)
              setWaStep("connected")
              onConnected?.()
            }}
          />
        )}

        {waStep === "connected" && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm text-emerald-600 dark:text-emerald-400 font-medium">
              <CheckCircle2 className="w-4 h-4" />
              WhatsApp terhubung
              {connectedNumber
                ? `: +${connectedNumber.slice(0, 2)} ${connectedNumber.slice(2, 6)} ${connectedNumber.slice(6, 9)} ${connectedNumber.slice(9)}`
                : ""}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disconnecting}
              className="h-8 text-xs gap-1.5 text-destructive hover:text-destructive"
              onClick={handleDisconnect}
            >
              {disconnecting && <Loader2 className="w-3 h-3 animate-spin" />}
              Putuskan Koneksi
            </Button>
          </div>
        )}
      </div>

      {/* Notification number section */}
      <div className="pt-5 border-t border-border space-y-3">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-muted-foreground" />
          <div>
            <h2 className="font-display font-semibold text-sm">Notifikasi Eskalasi</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Glim kirim WA ke nomor ini saat ada pesan sensitif atau percobaan manipulasi AI.
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label className="text-sm font-medium">Nomor WA Pribadi (untuk notifikasi)</Label>
          <Input
            placeholder="628123456789"
            value={notificationNumber}
            onChange={(e) => setNotificationNumber(e.target.value)}
            className="h-10"
          />
          <p className="text-xs text-muted-foreground">
            Kosongkan jika tidak ingin menerima notifikasi. Beda dari nomor bisnis WA di atas.
          </p>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleSaveNotification}
          disabled={savingNotif}
          className="h-8 text-xs gap-1.5"
        >
          {savingNotif ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <Bell className="w-3 h-3" />
          )}
          Simpan Nomor Notifikasi
        </Button>
      </div>
    </div>
  )
}
