/**
 * U-1 — upload de imagem do dashboard para o Storage.
 *
 * Substitui o `FileReader.readAsDataURL` que gravava `data:image/...` no
 * banco: valida tipo/tamanho, envia o ARQUIVO (FormData) para POST /api/upload
 * e devolve SOMENTE a URL retornada pelo servidor. Nunca devolve um data URL —
 * se a resposta vier estranha, o form não recebe nada (erro para o toast).
 */
import { fetchAuth } from "./fetch-auth"

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024 // 2MB (limite da rota /api/upload)

export type UploadImageResult = { url: string } | { error: string }

export async function uploadImageFile(file: File): Promise<UploadImageResult> {
  if (!file.type.startsWith("image/")) {
    return { error: "Selecione um arquivo de imagem" }
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return { error: "Imagem muito grande. Máximo: 2MB" }
  }

  try {
    const formData = new FormData()
    formData.append("file", file)

    const res = await fetchAuth("/api/upload", { method: "POST", body: formData })
    const data = await res.json().catch(() => ({}) as any)

    if (!res.ok) {
      return { error: data?.error || "Falha no upload da imagem" }
    }

    // Guard extra: só uma URL serve para o form — data URL jamais
    const url = data?.url
    if (typeof url !== "string" || !url || url.startsWith("data:")) {
      return { error: "Resposta inválida do servidor" }
    }
    return { url }
  } catch {
    return { error: "Falha no upload da imagem" }
  }
}
