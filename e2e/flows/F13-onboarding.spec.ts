import { expect, test } from "@playwright/test"

test.describe("F13 — Dashboard Onboarding", () => {
  test("F13.1 — Onboarding card shows correct state for new user", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: undefined })
    const page = await ctx.newPage()

    // Register a brand new user
    const email = `onboarding-${Date.now()}@glim-test.com`
    await page.goto("/register")
    await page.fill("#businessName", "Onboarding Test")
    await page.fill("#email", email)
    await page.fill("#password", "TestPassword123!")
    await page.fill("#inviteCode", process.env.TEST_INVITE_CODE || "")
    await page.click('button[type="submit"]')
    await page.waitForURL(/\/mulai/, { timeout: 15_000 })

    // First run starts with WhatsApp, which can be postponed
    await expect(page.getByRole("heading", { name: "Hubungkan WhatsApp" })).toBeVisible()
    await page.getByRole("button", { name: "Nanti saja" }).click()
    await expect(page.getByRole("heading", { name: "Catat satu pesanan" })).toBeVisible()

    // Dashboard keeps the two remaining steps
    await page.goto("/dashboard")
    await expect(page.locator("text=Siapkan akun kamu")).toBeVisible()
    await expect(page.locator("text=0 dari 2")).toBeVisible()

    await ctx.close()
  })

  test("F13.2 — One-page order schedules its reminders", async ({ page }) => {
    const inDays = (n: number) =>
      new Date(Date.now() + n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

    await page.goto("/pesanan/baru")
    await page.getByLabel("Nama pelanggan").fill("Dewi Onboarding")
    await page.getByLabel("Nomor WhatsApp pelanggan").fill("081311112222")
    await page.getByLabel("Pesanan", { exact: true }).fill("Kebaya wisuda")
    await page.getByLabel("Total harga (Rp)").fill("1500000")
    await page.getByLabel("DP (Rp)").fill("500000")
    await page.getByLabel("DP sudah dibayar").check()
    await page.getByLabel("Batas pelunasan").fill(inDays(20))
    await page.getByLabel("Jadwal fitting").fill(`${inDays(10)}T14:00`)
    await page.getByRole("button", { name: "Simpan dan jadwalkan pengingat" }).click()

    const result = page.getByTestId("quick-order-result")
    await expect(result.getByText("Konfirmasi pesanan")).toBeVisible()
    await expect(result.getByText("Pengingat pembayaran")).toHaveCount(1)
    await expect(result.getByText("Pengingat fitting")).toBeVisible()
  })
})
