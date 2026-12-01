import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import sharp from "sharp"

// S-1: "server-only" lança fora da camada server; aqui estamos em Node puro.
vi.mock("server-only", () => ({}))

const h = vi.hoisted(() => ({
  uploadCalls: [] as Array<{ bucket: string; path: string; contentType?: string }>,
  createClient: vi.fn(),
}))

// Qualquer upload real passaria por aqui — capturamos o path sem rede.
vi.mock("@supabase/supabase-js", () => ({
  createClient: h.createClient,
}))

import { compressAndUploadImage, uploadBase64Image } from "@/lib/image-upload"
import { getSupabase, SupabaseConfigError } from "@/lib/supabase"

const ENV_KEYS = [
  "SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_ANON_KEY",
] as const
const saved: Record<string, string | undefined> = {}

function fakeClient() {
  return {
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, _body: unknown, opts?: { contentType?: string }) => {
          h.uploadCalls.push({ bucket, path, contentType: opts?.contentType })
          return { data: { path }, error: null }
        },
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `https://example.supabase.co/storage/v1/object/public/${bucket}/${path}` },
        }),
      }),
    },
  }
}

async function tinyPng(): Promise<Buffer> {
  return sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 12, g: 200, b: 90 } },
  })
    .png()
    .toBuffer()
}

/** Buffer → File (Uint8Array cumpre BlobPart; Buffer<ArrayBufferLike> não). */
function pngFile(buffer: Buffer, name: string): File {
  return new File([new Uint8Array(buffer)], name, { type: "image/png" })
}

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k]
  h.uploadCalls.length = 0
  h.createClient.mockReset()
  h.createClient.mockReturnValue(fakeClient())
  delete process.env.NEXT_PUBLIC_SUPABASE_URL
  process.env.SUPABASE_URL = "https://example.supabase.co"
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test_key"
  process.env.SUPABASE_ANON_KEY = "sb_publishable_never_used"
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

describe("S-1 — upload com service role (fail-closed)", () => {
  it("(a) sem SUPABASE_SERVICE_ROLE_KEY: erro claro no getSupabase e upload responde 503", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY

    // erro claro (menciona a variável que falta)…
    let caught: unknown = null
    try {
      getSupabase()
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(SupabaseConfigError)
    expect((caught as Error).message).toContain("SUPABASE_SERVICE_ROLE_KEY")

    // …e o upload fecha: 503, sem criar client, sem enviar nada
    const file = pngFile(await tinyPng(), "x.png")
    const res = await compressAndUploadImage(file, "est_1", "req-a")
    expect(res.url).toBe("")
    expect(res.status).toBe(503)
    expect(res.error).toBe("Serviço de upload indisponível")
    expect(h.createClient).not.toHaveBeenCalled()
    expect(h.uploadCalls).toHaveLength(0)
  })

  it("(a2) uploadBase64Image também é fail-closed sem a service role", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY
    const png = await tinyPng()
    const res = await uploadBase64Image(
      `data:image/png;base64,${png.toString("base64")}`,
      "est_1",
      "req-a2"
    )
    expect(res.url).toBe("")
    expect(res.status).toBe(503)
    expect(h.createClient).not.toHaveBeenCalled()
    expect(h.uploadCalls).toHaveLength(0)
  })

  it("(b) o caminho do arquivo contém o establishmentId: ${establishmentId}/${uuid}.webp", async () => {
    const file = pngFile(await tinyPng(), "x.png")
    const res = await compressAndUploadImage(file, "est_42", "req-b")

    expect(res.error).toBeUndefined()
    expect(res.url).toContain("/images/est_42/")

    expect(h.uploadCalls).toHaveLength(1)
    const call = h.uploadCalls[0]
    expect(call.bucket).toBe("images")
    expect(call.path).toMatch(
      /^est_42\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/
    )
    expect(call.contentType).toBe("image/webp")

    // client criado com a service role — nunca com a ANON_KEY
    expect(h.createClient).toHaveBeenCalledTimes(1)
    const [, key] = h.createClient.mock.calls[0]
    expect(key).toBe("sb_secret_test_key")
    expect(key).not.toBe(process.env.SUPABASE_ANON_KEY)
  })

  it("(c) imagem acima do limite de pixels (25MP) é rejeitada antes de qualquer envio", { timeout: 30000 }, async () => {
    // 5001 × 5001 = 25.005.001 > 25.000.000
    const bigPng = await sharp({
      create: { width: 5001, height: 5001, channels: 3, background: { r: 200, g: 30, b: 30 } },
    })
      .png()
      .toBuffer()
    expect(5001 * 5001).toBeGreaterThan(25_000_000)

    const file = pngFile(bigPng, "big.png")
    const res = await compressAndUploadImage(file, "est_42", "req-c")

    expect(res.url).toBe("")
    expect(res.status).toBe(400)
    expect(res.error).toBe("Imagem inválida ou muito grande")
    expect(h.uploadCalls).toHaveLength(0)
  })
})
