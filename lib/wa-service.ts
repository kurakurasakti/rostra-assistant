/**
 * Call the WhatsApp service. Server-side only: every request carries the shared secret, without
 * which the service rejects it. Use this instead of calling fetch() with WA_SERVICE_URL.
 */
export async function waServiceFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const base = process.env.WA_SERVICE_URL?.replace(/\/$/, "")
  if (!base) throw new Error("WA_SERVICE_URL not set")

  const headers = new Headers(init.headers)
  headers.set("x-webhook-secret", process.env.WEBHOOK_SECRET ?? "")
  const res = await fetch(`${base}${path}`, { ...init, headers })
  if (res.status === 401) {
    console.error("[wa-service] rejected our secret: WEBHOOK_SECRET differs from the WA service's")
  }
  return res
}
