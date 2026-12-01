import { describe, it, expect, vi, afterEach } from "vitest"

// image-upload → supabase → "server-only" lança fora da camada server
vi.mock("server-only", () => ({}))

import { uploadImageFile, MAX_IMAGE_BYTES } from "@/lib/upload-client"

const STORAGE_URL = "https://proj-abc.supabase.co/storage/v1/object/public/images/est_1/abc.webp"

function fileOf(parts: BlobPart[], type: string, size?: number): File {
  const f = new File(parts, "img", { type })
  if (size !== undefined) Object.defineProperty(f, "size", { value: size })
  return f
}

function mockFetchOnce(payload: { ok: boolean; status?: number; body: any }) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: payload.ok,
    status: payload.status ?? (payload.ok ? 200 : 400),
    json: async () => payload.body,
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("uploadImageFile (U-1 — o form guarda a URL, nunca o data URL)", () => {
  it("(d) guarda a URL retornada pelo /api/upload (não um data URL)", async () => {
    const fetchMock = mockFetchOnce({ ok: true, body: { url: STORAGE_URL } })

    const result = await uploadImageFile(fileOf(["x"], "image/png"))

    expect(result).toEqual({ url: STORAGE_URL })
    expect((result as any).url.startsWith("data:")).toBe(false)

    // enviou o ARQUIVO em FormData para /api/upload (não base64 no body)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe("/api/upload")
    const init = fetchMock.mock.calls[0][1]
    expect(init.body).toBeInstanceOf(FormData)
    expect(init.method).toBe("POST")
  })

  it("se o servidor responder com um data URL, o form NÃO recebe nada", async () => {
    mockFetchOnce({ ok: true, body: { url: "data:image/png;base64,AAAA" } })
    const result = await uploadImageFile(fileOf(["x"], "image/png"))
    expect(result).toEqual({ error: "Resposta inválida do servidor" })
  })

  it("falha do upload vira erro (para o toast), sem valor no form", async () => {
    mockFetchOnce({ ok: false, status: 503, body: { error: "Serviço de upload indisponível" } })
    const result = await uploadImageFile(fileOf(["x"], "image/png"))
    expect(result).toEqual({ error: "Serviço de upload indisponível" })
  })

  it("rejeita tipo não-imagem antes de enviar", async () => {
    const fetchMock = mockFetchOnce({ ok: true, body: { url: STORAGE_URL } })
    const result = await uploadImageFile(fileOf(["x"], "application/pdf"))
    expect(result).toEqual({ error: "Selecione um arquivo de imagem" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejeita arquivo acima de 2MB antes de enviar", async () => {
    const fetchMock = mockFetchOnce({ ok: true, body: { url: STORAGE_URL } })
    const big = fileOf(["x"], "image/png", MAX_IMAGE_BYTES + 1)
    const result = await uploadImageFile(big)
    expect(result).toEqual({ error: "Imagem muito grande. Máximo: 2MB" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("erro de rede vira mensagem genérica", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")))
    const result = await uploadImageFile(fileOf(["x"], "image/png"))
    expect(result).toEqual({ error: "Falha no upload da imagem" })
  })
})
