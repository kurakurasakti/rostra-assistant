"use client"

import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import QuickOrder from "@/components/orders/QuickOrder"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import WhatsAppConnect from "@/components/whatsapp/WhatsAppConnect"
import { apiFetch } from "@/lib/api-client"
import { createClient } from "@/lib/supabase/client"

type Step = "loading" | "whatsapp" | "order"

/** First-run flow: connect WhatsApp, record one order, see the reminders it scheduled. */
export default function StartPage() {
  const router = useRouter()
  const [step, setStep] = useState<Step>("loading")
  const [waConnected, setWaConnected] = useState(false)
  const [hasOrder, setHasOrder] = useState(false)

  useEffect(() => {
    let active = true
    Promise.all([
      apiFetch<{ connected?: boolean }>("/api/whatsapp/status"),
      createClient().from("orders").select("id").limit(1),
    ]).then(([status, orders]) => {
      if (!active) return
      const connected = status.ok && status.data.connected === true
      const ordered = (orders.data?.length ?? 0) > 0
      if (connected && ordered) {
        router.replace("/dashboard")
        return
      }
      setWaConnected(connected)
      setHasOrder(ordered)
      setStep(connected ? "order" : "whatsapp")
    })
    return () => {
      active = false
    }
  }, [router])

  function next() {
    if (hasOrder) router.push("/dashboard")
    else setStep("order")
  }

  if (step === "loading") {
    return (
      <div className="mx-auto max-w-lg space-y-4 px-4 py-6" aria-busy="true">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
      </div>
    )
  }

  const isWhatsApp = step === "whatsapp"
  return (
    <div className="mx-auto max-w-lg px-4 py-6 sm:py-10">
      {!hasOrder && (
        <p className="text-sm text-muted-foreground">Langkah {isWhatsApp ? 1 : 2} dari 2</p>
      )}
      <h1 className="mt-1 font-display text-2xl font-medium tracking-tight text-foreground">
        {isWhatsApp ? "Hubungkan WhatsApp" : "Catat satu pesanan"}
      </h1>
      <p className="mb-6 mt-2 text-sm text-muted-foreground">
        {isWhatsApp
          ? "Pengingat DP dan fitting dikirim dari nomor bisnismu sendiri."
          : "Glim menjadwalkan pengingat pembayaran dan fitting dari sini."}
      </p>

      {isWhatsApp ? (
        <>
          <WhatsAppConnect
            onConnected={() => {
              setWaConnected(true)
              next()
            }}
          />
          <Button
            type="button"
            variant="ghost"
            className="mt-6 h-11 w-full text-muted-foreground"
            onClick={next}
          >
            Nanti saja
          </Button>
        </>
      ) : (
        <QuickOrder waConnected={waConnected} />
      )}
    </div>
  )
}
