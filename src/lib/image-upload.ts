import sharp from "sharp"
import { randomUUID } from "node:crypto"
import { getSupabase, SupabaseConfigError } from "./supabase"
import { logger } from "./logger"
import type { SupabaseClient } from "@supabase/supabase-js"

const MAX_SIZE_BYTES = 2 * 1024 * 1024 // 2MB
const MAX_WIDTH = 1200
const WEBP_QUALITY = 80
// S-1: limite de pixels de entrada — corta decompression bomb (imagem gigante
// que estoura a memória durante o decode antes de qualquer checagem de tamanho)
const MAX_PIXELS = 25_000_000
// Pasta por loja: todo objeto fica sob ${establishmentId}/…
const PATH_RE = /^[A-Za-z0-9_-]{1,64}$/

export interface UploadResult {
  url: string
  error?: string
  status?: number
}

/** Fail-closed: sem service role (ou URL) não há upload — 503, mensagem
 * genérica ao cliente, detalhe no logger com requestId. */
function gateStorage(requestId?: string, establishmentId?: string):
  | { client: SupabaseClient; result?: undefined }
  | { client?: undefined; result: UploadResult } {
  try {
    return { client: getSupabase() }
  } catch (err) {
    if (err instanceof SupabaseConfigError) {
      logger.error("image-upload", "Supabase Storage não configurado (fail-closed)", {
        requestId,
        establishmentId,
        reason: err.message,
      })
      return { result: { url: "", error: "Serviço de upload indisponível", status: 503 } }
    }
    throw err
  }
}

function encodeWebp(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer, { limitInputPixels: MAX_PIXELS })
    .resize({ width: MAX_WIDTH, withoutEnlargement: true })
    .webp({ quality: WEBP_QUALITY })
    .toBuffer()
}

/** Reencoda e envia para `${establishmentId}/${uuid}.webp`. */
async function storeWebp(
  client: SupabaseClient,
  establishmentId: string,
  compressed: Buffer,
  requestId?: string
): Promise<{ path?: string; result?: UploadResult }> {
  const path = `${establishmentId}/${randomUUID()}.webp`
  const { data, error } = await client.storage.from("images").upload(path, compressed, {
    contentType: "image/webp",
    cacheControl: "31536000",
  })
  if (error || !data) {
    logger.error("image-upload", "falha no upload para o Supabase Storage", {
      requestId,
      establishmentId,
      error: error?.message,
    })
    return { result: { url: "", error: "Não foi possível enviar a imagem", status: 500 } }
  }
  return { path: data.path }
}

function publicUrl(client: SupabaseClient, path: string): string {
  const { data } = client.storage.from("images").getPublicUrl(path)
  return data.publicUrl
}

function validTenant(establishmentId: string): boolean {
  return typeof establishmentId === "string" && PATH_RE.test(establishmentId)
}

export async function uploadBase64Image(
  dataUri: string,
  establishmentId: string,
  requestId?: string
): Promise<UploadResult> {
  if (!validTenant(establishmentId)) {
    logger.error("image-upload", "establishmentId inválido no upload base64", { requestId })
    return { url: "", error: "Erro interno ao salvar imagem", status: 500 }
  }

  const gate = gateStorage(requestId, establishmentId)
  if (gate.result) return gate.result
  const client = gate.client

  try {
    const base64Data = dataUri.split(",")[1]
    if (!base64Data) {
      return { url: "", error: "Formato base64 inválido", status: 400 }
    }

    const buffer = Buffer.from(base64Data, "base64")

    let compressed: Buffer
    try {
      compressed = await encodeWebp(buffer)
    } catch (err: any) {
      logger.error("image-upload", "falha ao reencodar imagem base64", {
        requestId,
        establishmentId,
        error: err?.message,
      })
      return { url: "", error: "Imagem inválida ou muito grande", status: 400 }
    }

    const stored = await storeWebp(client, establishmentId, compressed, requestId)
    if (stored.result) return stored.result

    return { url: publicUrl(client, stored.path!) }
  } catch (err: any) {
    logger.error("image-upload", "falha em upload-base64", {
      requestId,
      establishmentId,
      error: err?.message,
    })
    return { url: "", error: "Erro ao processar imagem", status: 500 }
  }
}

export async function compressAndUploadImage(
  file: File,
  establishmentId: string,
  requestId?: string
): Promise<UploadResult> {
  if (!validTenant(establishmentId)) {
    logger.error("image-upload", "establishmentId inválido no upload", { requestId })
    return { url: "", error: "Erro interno ao salvar imagem", status: 500 }
  }

  const gate = gateStorage(requestId, establishmentId)
  if (gate.result) return gate.result
  const client = gate.client

  if (file.size > MAX_SIZE_BYTES) {
    return {
      url: "",
      error: `Imagem muito grande. Máximo: ${MAX_SIZE_BYTES / 1024 / 1024}MB`,
      status: 400,
    }
  }

  try {
    const bytes = await file.arrayBuffer()
    const buffer = Buffer.from(bytes)

    let compressed: Buffer
    try {
      compressed = await encodeWebp(buffer)
    } catch (err: any) {
      // Estourou limitInputPixels, não é imagem válida, etc.
      logger.error("image-upload", "falha ao reencodar imagem", {
        requestId,
        establishmentId,
        error: err?.message,
      })
      return { url: "", error: "Imagem inválida ou muito grande", status: 400 }
    }

    const stored = await storeWebp(client, establishmentId, compressed, requestId)
    if (stored.result) return stored.result

    return { url: publicUrl(client, stored.path!) }
  } catch (err: any) {
    logger.error("image-upload", "falha em compress-and-upload", {
      requestId,
      establishmentId,
      error: err?.message,
    })
    return { url: "", error: "Erro ao processar imagem", status: 500 }
  }
}
