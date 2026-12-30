"use client"

import { Copy, Loader2 } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiFetch } from "@/lib/api-client"

type Step = "idle" | "working" | "code" | "qr"
type Method = "code" | "qr"

const POLL_MS = 3000
// WhatsApp replaces the QR every 20-60 seconds
const QR_REFRESH_EVERY_POLLS = 4

/** Link a WhatsApp number: with a typed code (works on the phone itself) or by scanning a QR. */
export default function WhatsAppConnect({
  onConnected,
}: {
  onConnected: (number: string) => void
}) {
  const [step, setStep] = useState<Step>("idle")
  const [method, setMethod] = useState<Method>("code")
  const [codeSupported, setCodeSupported] = useState(true)
  const [number, setNumber] = useState("")
  const [code, setCode] = useState("")
  const [qr, setQr] = useState("")
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // Bumped on cancel/unmount so a slow response cannot reopen a flow the user left
  const attemptRef = useRef(0)

  const stop = useCallback(() => {
    attemptRef.current++
    if (pollRef.current) clearInterval(pollRef.current)
    pollRef.current = null
  }, [])

  useEffect(() => {
    // A second device is only at hand on a computer; on a phone the QR cannot be scanned
    if (window.matchMedia("(pointer: fine)").matches) setMethod("qr")
    return stop
  }, [stop])

  function finish(connectedNumber: string) {
    stop()
    toast.success("WhatsApp berhasil terhubung!")
    // Give WhatsApp a moment to deliver the chat history before asking the service to replay it
    setTimeout(() => {
      fetch("/api/whatsapp/sync-history", { method: "POST" }).catch((err) =>
        console.error("[whatsapp] sync-history failed:", err),
      )
    }, 10000)
    onConnected(connectedNumber)
  }

  function startPolling(withQr: boolean) {
    const attempt = attemptRef.current
    let polls = 0
    pollRef.current = setInterval(async () => {
      polls++
      const status = await apiFetch<{ connected?: boolean; number?: string | null }>(
        "/api/whatsapp/status",
      )
      if (attempt !== attemptRef.current) return
      if (status.ok && status.data.connected) {
        finish(status.data.number ?? "")
        return
      }
      if (withQr && polls % QR_REFRESH_EVERY_POLLS === 0) {
        const fresh = await apiFetch<{ qr?: string }>("/api/whatsapp/qr")
        if (attempt === attemptRef.current && fresh.ok && fresh.data.qr) setQr(fresh.data.qr)
      }
    }, POLL_MS)
  }

  async function requestCode() {
    stop()
    const attempt = attemptRef.current
    setStep("working")
    const { ok, data, error } = await apiFetch<{
      supported: boolean
      status?: string
      code?: string
    }>(
      "/api/whatsapp/pair",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ whatsapp_number: number }),
      },
      "Gagal meminta kode.",
    )
    if (attempt !== attemptRef.current) return
    if (!ok) {
      toast.error(error)
      setStep("idle")
      return
    }
    if (!data.supported) {
      setCodeSupported(false)
      setMethod("qr")
      setStep("idle")
      return
    }
    if (data.status === "connected") {
      finish("")
      return
    }
    setCode(data.code ?? "")
    setStep("code")
    startPolling(false)
  }

  async function requestQr() {
    stop()
    const attempt = attemptRef.current
    setStep("working")
    const { ok, data, error } = await apiFetch<{ qr?: string; status?: string }>(
      "/api/whatsapp/connect",
      { method: "POST" },
      "Gagal membuat QR.",
    )
    if (attempt !== attemptRef.current) return
    if (ok && data.status === "connected") {
      finish("")
      return
    }
    if (!ok || !data.qr) {
      toast.error(error ?? "QR tidak tersedia. Coba lagi.")
      setStep("idle")
      return
    }
    setQr(data.qr)
    setStep("qr")
    startPolling(true)
  }

  function cancel() {
    stop()
    setStep("idle")
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code)
      toast.success("Kode disalin.")
    } catch {
      toast.error("Gagal menyalin. Ketik kodenya manual.")
    }
  }

  if (step === "working") {
    return (
      <div className="space-y-3 py-4" role="status">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Menyiapkan sambungan, bisa sampai 30 detik...
        </p>
        <Button type="button" variant="ghost" onClick={cancel}>
          Batal
        </Button>
      </div>
    )
  }

  if (step === "code") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3">
          <p
            data-testid="pairing-code"
            className="font-mono text-2xl font-semibold tracking-widest text-foreground"
          >
            {code.slice(0, 4)}-{code.slice(4)}
          </p>
          <Button type="button" variant="outline" className="h-10 gap-1.5" onClick={copyCode}>
            <Copy className="h-4 w-4" />
            Salin
          </Button>
        </div>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-foreground">
          <li>Buka WhatsApp di HP ini, lalu masuk ke menu Perangkat tertaut.</li>
          <li>Ketuk Tautkan perangkat, lalu Tautkan dengan nomor telepon saja.</li>
          <li>Masukkan kode di atas, lalu kembali ke halaman ini.</li>
        </ol>
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" />
          Menunggu WhatsApp terhubung...
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="h-10" onClick={requestCode}>
            Minta kode baru
          </Button>
          <Button type="button" variant="ghost" className="h-10" onClick={cancel}>
            Ganti nomor
          </Button>
        </div>
      </div>
    )
  }

  if (step === "qr") {
    return (
      <div className="space-y-4">
        <div className="inline-block rounded-lg border border-border bg-white p-2">
          {/* biome-ignore lint/performance/noImgElement: data URL, nothing to optimise */}
          <img
            src={
              qr.startsWith("data:") || qr.startsWith("http") ? qr : `data:image/png;base64,${qr}`
            }
            alt="QR untuk menghubungkan WhatsApp"
            className="h-56 w-56"
          />
        </div>
        <p className="text-sm text-foreground">
          Di HP bisnismu, buka WhatsApp, masuk ke Perangkat tertaut, ketuk Tautkan perangkat, lalu
          arahkan kamera ke QR ini.
        </p>
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" />
          Menunggu scan...
        </p>
        <Button type="button" variant="ghost" className="h-10" onClick={cancel}>
          Batal
        </Button>
      </div>
    )
  }

  if (method === "qr") {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {codeSupported
            ? "Tampilkan QR di layar ini, lalu scan dengan HP yang memakai nomor bisnismu."
            : "Sambungan dengan kode belum tersedia. Buka halaman ini di laptop atau HP lain, lalu scan QR-nya dengan HP bisnismu."}
        </p>
        <Button type="button" className="h-11 w-full sm:w-auto sm:px-6" onClick={requestQr}>
          Tampilkan QR
        </Button>
        {codeSupported && (
          <Button
            type="button"
            variant="link"
            className="h-10 w-full sm:w-auto"
            onClick={() => setMethod("code")}
          >
            Pakai kode, tanpa scan
          </Button>
        )}
      </div>
    )
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        void requestCode()
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="wa-number">Nomor WhatsApp bisnis</Label>
        <Input
          id="wa-number"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="08123456789"
          value={number}
          onChange={(e) => setNumber(e.target.value)}
          required
          className="h-11"
        />
      </div>
      <Button type="submit" className="h-11 w-full sm:w-auto sm:px-6" disabled={!number.trim()}>
        Dapatkan kode
      </Button>
      <Button
        type="button"
        variant="link"
        className="h-10 w-full sm:w-auto"
        onClick={() => setMethod("qr")}
      >
        Pakai QR di layar lain
      </Button>
    </form>
  )
}
