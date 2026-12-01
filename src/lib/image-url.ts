/**
 * U-1 — validação de URL de imagem persistida (defesa server-side).
 *
 * O dashboard parou de gravar `data:image/...;base64,...` no banco (imagens
 * vão para o Supabase Storage via POST /api/upload). Este helper impede que o
 * base64 volte por qualquer rota que grave campos de imagem:
 *
 * - `data:*` → 400 (nunca mais base64 no banco);
 * - string com mais de 2048 caracteres → 400;
 * - só `https://` no MESMO host do Storage (`NEXT_PUBLIC_SUPABASE_URL`) →
 *   senão 400 (URL externa/host arbitrário = SSRF/storage de terceiros);
 * - vazio/null → ok (limpa o campo);
 * - Storage não configurado (variável obrigatória ausente) e valor preenchido
 *   → 503 (fail-closed: não há como validar o host).
 */

export const MAX_IMAGE_URL_LENGTH = 2048

export type ImageUrlCheck =
  | { ok: true; value: string | null }
  | { ok: false; status: 400 | 503; error: string }

function storageHost(): string | null {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || ""
  if (!base) return null
  try {
    return new URL(base).hostname
  } catch {
    return null
  }
}

export function validateImageUrl(value: unknown): ImageUrlCheck {
  // Limpar o campo é sempre permitido
  if (value === null || value === undefined || value === "") {
    return { ok: true, value: null }
  }

  if (typeof value !== "string") {
    return { ok: false, status: 400, error: "Imagem inválida" }
  }

  // O base64 nunca mais entra no banco (U-1)
  if (value.startsWith("data:")) {
    return { ok: false, status: 400, error: "Imagem inválida: envie o arquivo para /api/upload" }
  }

  if (value.length > MAX_IMAGE_URL_LENGTH) {
    return { ok: false, status: 400, error: "URL de imagem muito longa" }
  }

  const host = storageHost()
  if (!host) {
    return { ok: false, status: 503, error: "Serviço de upload indisponível" }
  }

  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { ok: false, status: 400, error: "URL de imagem inválida" }
  }

  if (url.protocol !== "https:") {
    return { ok: false, status: 400, error: "URL de imagem deve ser https" }
  }

  if (url.hostname !== host) {
    return { ok: false, status: 400, error: "Host de imagem não permitido" }
  }

  return { ok: true, value }
}
