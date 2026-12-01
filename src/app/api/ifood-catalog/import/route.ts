import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { verifyAuth } from "@/lib/auth"
import { getSupabase, SupabaseConfigError } from "@/lib/supabase"
import { getRequestId, logger } from "@/lib/logger"
import sharp from "sharp"
import { randomUUID } from "node:crypto"

// S-1: mesmo pipeline do upload do cardápio — reencodar para WebP e cortar
// decompression bomb antes de gravar no storage.
const MAX_PIXELS = 25_000_000
const MAX_WIDTH = 1200
const WEBP_QUALITY = 80

interface ImportOption {
  id: string
  name: string
  description: string
  price: number
  status: string
}

interface ImportOptionGroup {
  id: string
  name: string
  min: number
  max: number
  options: ImportOption[]
}

interface ImportItem {
  id: string
  name: string
  description: string
  price: number
  originalPrice: number
  imagePath: string | null
  targetCategoryId: string
  ifoodCategoryName?: string
  optionGroups: ImportOptionGroup[]
}

async function downloadImage(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      redirect: "follow",
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) return null
    const arrayBuffer = await res.arrayBuffer()
    return Buffer.from(arrayBuffer)
  } catch {
    return null
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = verifyAuth(req)
    if (!auth) {
      return NextResponse.json({ error: "Não autorizado" }, { status: 401 })
    }

    const body = await req.json()
    const { items } = body

    if (!items || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { error: "Nenhum item para importar" },
        { status: 400 }
      )
    }

    // S-1: service role no servidor; sem a variável → 503 (fail-closed),
    // nunca "seguir mesmo assim" com a anon key.
    let supabase: ReturnType<typeof getSupabase>
    try {
      supabase = getSupabase()
    } catch (err) {
      if (err instanceof SupabaseConfigError) {
        logger.error("ifood-catalog-import", "Supabase Storage não configurado (fail-closed)", {
          requestId: getRequestId(req),
          establishmentId: auth.establishmentId,
          reason: err.message,
        })
        return NextResponse.json(
          { error: "Serviço de upload indisponível" },
          { status: 503 }
        )
      }
      throw err
    }

    const results = {
      created: 0,
      optionsCreated: 0,
      imagesDownloaded: 0,
      imagesFailed: 0,
      errors: [] as string[],
    }

    for (const item of items) {
      try {
        let categoryId = item.targetCategoryId

        if (!categoryId) {
          const newCat = await prisma.category.create({
            data: {
              name: item.ifoodCategoryName || "Sem categoria",
              establishmentId: auth.establishmentId,
              order: 0,
            },
          })
          categoryId = newCat.id
        }

        let imageUrl: string | null = null
        if (item.imagePath) {
          try {
            const imageBuffer = await downloadImage(item.imagePath)
            if (imageBuffer && imageBuffer.length > 0 && imageBuffer.length < 5 * 1024 * 1024) {
              // S-1: reencodar com sharp (como no upload do cardápio) em vez de
              // gravar o buffer cru com contentType fixo — normaliza para WebP,
              // redimensiona e aplica limitInputPixels.
              const compressed = await sharp(imageBuffer, { limitInputPixels: MAX_PIXELS })
                .resize({ width: MAX_WIDTH, withoutEnlargement: true })
                .webp({ quality: WEBP_QUALITY })
                .toBuffer()
              const fileName = `products/${auth.establishmentId}/${randomUUID()}.webp`
              const { data: uploadData, error: uploadError } = await supabase.storage
                .from("Imagens")
                .upload(fileName, compressed, {
                  contentType: "image/webp",
                })

              if (!uploadError && uploadData) {
                const { data: urlData } = supabase.storage
                  .from("Imagens")
                  .getPublicUrl(uploadData.path)
                imageUrl = urlData.publicUrl
                results.imagesDownloaded++
              } else {
                logger.error("ifood-catalog-import", "falha no upload da imagem do iFood", {
                  requestId: getRequestId(req),
                  establishmentId: auth.establishmentId,
                  error: uploadError?.message,
                })
                results.imagesFailed++
              }
            } else {
              results.imagesFailed++
            }
          } catch (err: any) {
            logger.error("ifood-catalog-import", "falha ao processar imagem do iFood", {
              requestId: getRequestId(req),
              establishmentId: auth.establishmentId,
              error: err?.message,
            })
            results.imagesFailed++
          }
        }

        const product = await prisma.product.create({
          data: {
            name: item.name,
            description: item.description || null,
            price: item.price,
            image: imageUrl,
            isAvailable: item.status === "AVAILABLE",
            categoryId,
            establishmentId: auth.establishmentId,
            onSale: item.originalPrice > item.price,
            promoPrice: item.originalPrice > item.price ? item.price : null,
            order: 0,
            ifoodItemId: item.id || null,
            ifoodGroupId: item.ifoodGroupId || null,
          },
        })

        results.created++

        // Create AdditionalOption records from optionGroups
        if (item.optionGroups && item.optionGroups.length > 0) {
          for (let groupIdx = 0; groupIdx < item.optionGroups.length; groupIdx++) {
            const og = item.optionGroups[groupIdx]

            // Determine selection type
            let selectionType = "multiple"
            if (og.min >= 1 && og.max === 1) {
              selectionType = "required"
            } else if (og.max === 1) {
              selectionType = "single"
            }

            for (let optIdx = 0; optIdx < og.options.length; optIdx++) {
              const opt = og.options[optIdx]

              await prisma.additionalOption.create({
                data: {
                  name: opt.name,
                  price: opt.price,
                  selectionType,
                  inputType: "radio",
                  groupName: og.name,
                  headerText: og.min >= 1
                    ? `Escolha ${og.min === og.max ? og.min : `de ${og.min} a ${og.max}`}`
                    : `Escolha até ${og.max}`,
                  maxSelection: og.max || null,
                  order: optIdx,
                  groupOrder: groupIdx,
                  productId: product.id,
                  establishmentId: auth.establishmentId,
                },
              })

              results.optionsCreated++
            }
          }
        }
      } catch (error: any) {
        // Nunca devolver error.message ao cliente (regra global) — detalhe só
        // no log, com requestId.
        logger.error("ifood-catalog-import", "falha ao importar item do catálogo", {
          requestId: getRequestId(req),
          establishmentId: auth.establishmentId,
          error: error?.message,
        })
        results.errors.push(`Erro ao importar "${item.name}"`)
      }
    }

    return NextResponse.json(results)
  } catch (error: any) {
    logger.error("ifood-catalog-import", "erro ao importar o catálogo do iFood", { requestId: getRequestId(req), error: error?.message })
    return NextResponse.json(
      { error: "Erro ao importar catálogo" },
      { status: 500 }
    )
  }
}
