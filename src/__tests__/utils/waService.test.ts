import { afterEach, expect, it, vi } from "vitest"
import { sendTextMessage } from "@/lib/whatsapp"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it("sends the shared secret to the WA service and keeps the caller's headers", async () => {
  vi.stubEnv("WA_SERVICE_URL", "https://wa.example/")
  vi.stubEnv("WEBHOOK_SECRET", "s3cret")
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}"))
  vi.stubGlobal("fetch", fetchMock)

  await sendTextMessage("628123456789", "Halo", "user-1")

  const [url, init] = fetchMock.mock.calls[0]
  const headers = new Headers(init.headers)
  expect(url).toBe("https://wa.example/session/user-1/send")
  expect(headers.get("x-webhook-secret")).toBe("s3cret")
  expect(headers.get("content-type")).toBe("application/json")
})
