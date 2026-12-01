import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// image-upload → supabase → "server-only" lança fora da camada server
vi.mock("server-only", () => ({}))

const prismaMock = vi.hoisted(() => ({
  product: {
    findFirst: vi.fn(),
    update: vi.fn(),
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

vi.mock("@/lib/require-auth", () => ({
  requireEstablishment: vi.fn(() => ({
    user: { establishmentId: "est_1", role: "admin" },
    error: null,
  })),
}))

import { NextRequest } from "next/server"
import { PATCH } from "@/app/api/products/[id]/route"

const STORAGE = "https://proj-abc.supabase.co"
const savedEnv: Record<string, string | undefined> = {}

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/products/p1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  savedEnv.NEXT_PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
  process.env.NEXT_PUBLIC_SUPABASE_URL = STORAGE
  prismaMock.product.findFirst.mockResolvedValue({ id: "p1" })
  prismaMock.product.update.mockImplementation(({ data }: any) =>
    Promise.resolve({ id: "p1", ...data })
  )
})

afterEach(() => {
  vi.clearAllMocks()
  if (savedEnv.NEXT_PUBLIC_SUPABASE_URL === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
  else process.env.NEXT_PUBLIC_SUPABASE_URL = savedEnv.NEXT_PUBLIC_SUPABASE_URL!
})

describe("PATCH /api/products/[id] — U-1 (imagem sem base64)", () => {
  it("(a) image com data:image/png;base64,... => 400 e nada é gravado", async () => {
    const res = await PATCH(patchReq({ image: "data:image/png;base64,iVBORw0KGgo=" }), {
      params: { id: "p1" },
    })
    expect(res.status).toBe(400)
    expect(prismaMock.product.update).not.toHaveBeenCalled()
  })

  it("(b) image com URL do Storage => 200 e a URL é gravada", async () => {
    const url = `${STORAGE}/storage/v1/object/public/images/est_1/abc.webp`
    const res = await PATCH(patchReq({ image: url }), { params: { id: "p1" } })
    expect(res.status).toBe(200)
    expect(prismaMock.product.update).toHaveBeenCalledTimes(1)
    expect(prismaMock.product.update.mock.calls[0][0].data.image).toBe(url)
  })

  it("(c) image de host externo => 400 e nada é gravado", async () => {
    const res = await PATCH(patchReq({ image: "https://evil.example.com/f.png" }), {
      params: { id: "p1" },
    })
    expect(res.status).toBe(400)
    expect(prismaMock.product.update).not.toHaveBeenCalled()
  })

  it("limpar a imagem (\"\" / null) continua permitido", async () => {
    const res = await PATCH(patchReq({ image: "" }), { params: { id: "p1" } })
    expect(res.status).toBe(200)
    expect(prismaMock.product.update.mock.calls[0][0].data.image).toBeNull()
  })
})
