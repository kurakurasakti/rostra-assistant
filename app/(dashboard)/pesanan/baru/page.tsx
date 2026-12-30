import QuickOrder from "@/components/orders/QuickOrder"
import { createClient } from "@/lib/supabase/server"

export default async function NewOrderPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const { data: profile } = await supabase
    .from("profiles")
    .select("wa_connected")
    .eq("id", user?.id ?? "")
    .maybeSingle()

  return (
    <div className="mx-auto max-w-lg px-4 py-6 sm:py-10">
      <h1 className="mb-6 font-display text-2xl font-medium tracking-tight text-foreground">
        Catat pesanan
      </h1>
      <QuickOrder waConnected={profile?.wa_connected ?? false} />
    </div>
  )
}
