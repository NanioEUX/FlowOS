import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { validateImageUrl, MAX_IMAGE_URL_LENGTH } from "@/lib/image-url"

const STORAGE = "https://proj-abc.supabase.co"
const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  savedEnv.NEXT_PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
  savedEnv.SUPABASE_URL = process.env.SUPABASE_URL
  process.env.NEXT_PUBLIC_SUPABASE_URL = STORAGE
  delete process.env.SUPABASE_URL
})

afterEach(() => {
  for (const k of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"] as const) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]!
  }
})

describe("validateImageUrl (U-1 — sem base64 no banco)", () => {
  it("(a) data URL => 400", () => {
    const check = validateImageUrl("data:image/png;base64,iVBORw0KGgo=")
    expect(check.ok).toBe(false)
    if (!check.ok) {
      expect(check.status).toBe(400)
      expect(check.error).toMatch(/upload/i)
    }
  })

  it("(b) URL do host do Storage => aceita", () => {
    const url = `${STORAGE}/storage/v1/object/public/images/est_1/abc.webp`
    const check = validateImageUrl(url)
    expect(check).toEqual({ ok: true, value: url })
  })

  it("(c) URL de outro host => 400", () => {
    const check = validateImageUrl("https://evil.example.com/foto.png")
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.status).toBe(400)
  })

  it("vazio/null => limpa o campo", () => {
    expect(validateImageUrl("")).toEqual({ ok: true, value: null })
    expect(validateImageUrl(null)).toEqual({ ok: true, value: null })
    expect(validateImageUrl(undefined)).toEqual({ ok: true, value: null })
  })

  it("URL longa demais (>2048) => 400", () => {
    const long = `${STORAGE}/storage/v1/object/public/images/${"a".repeat(MAX_IMAGE_URL_LENGTH)}.webp`
    expect(long.length).toBeGreaterThan(MAX_IMAGE_URL_LENGTH)
    const check = validateImageUrl(long)
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.status).toBe(400)
  })

  it("http:// (sem https) => 400", () => {
    const check = validateImageUrl("http://proj-abc.supabase.co/img.webp")
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.status).toBe(400)
  })

  it("não-string => 400", () => {
    expect(validateImageUrl({ url: "x" }).ok).toBe(false)
    expect(validateImageUrl(123).ok).toBe(false)
  })

  it("fail-closed: Storage não configurado e valor preenchido => 503", () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.SUPABASE_URL
    const check = validateImageUrl(`${STORAGE}/img.webp`)
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.status).toBe(503)
    // campo vazio continua sendo aceito (não depende do host)
    expect(validateImageUrl("")).toEqual({ ok: true, value: null })
  })
})
