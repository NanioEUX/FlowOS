import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireEstablishment } from "@/lib/require-auth"
import { getRequestId, logger } from "@/lib/logger"
import { pickUpdateData } from "@/lib/safe-update"
import { validateImageUrl } from "@/lib/image-url"
import { compressAndUploadImage } from "@/lib/image-upload"

export const dynamic = "force-dynamic"

// F2-001 — mass assignment: só escalares do modelo Product entram no update.
// De fora: id/establishmentId/createdAt/updatedAt (identidade e tenant) e
// relações (stockLinks/likes/… — nested write). likes também fica de fora:
// curte via POST /api/products/[id]/like.
const PRODUCT_PATCH_FIELDS = [
  "name", "description", "price", "image", "isAvailable", "sendToPrep",
  "availableOnline", "availablePresencial", "availableWhatsapp", "onSale",
  "promoPrice", "isNew", "newUntil", "order", "badge", "featured",
  "featuredOrder", "featuredDiscountPrice", "zoomEnabled", "ifoodItemId",
  "ifoodGroupId", "ifoodProductId", "syncToIfood", "ifoodPrice",
  "ifoodPriceLocked", "categoryId", "stockItemId", "recommendedProductIds",
] as const

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { user, error } = requireEstablishment(req)
    if (error) return error

    const product = await prisma.product.findFirst({
      where: { id: params.id, establishmentId: user.establishmentId },
      include: {
        stockLinks: true,
        stockItem: true,
      },
    })
    if (!product) {
      return NextResponse.json({ error: "Produto não encontrado" }, { status: 404 })
    }
    return NextResponse.json(product)
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { user, error } = requireEstablishment(req)
    if (error) return error

    const { id } = params

    // Verify product belongs to this establishment
    const existing = await prisma.product.findFirst({
      where: { id, establishmentId: user.establishmentId },
      select: { id: true },
    })
    if (!existing) {
      return NextResponse.json({ error: "Produto não encontrado" }, { status: 404 })
    }

    const contentType = req.headers.get("content-type") || ""
    let data: any = {}

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData()
      const booleanFields = ["sendToPrep", "onSale", "active", "available", "availableOnline", "availablePresencial", "availableWhatsapp", "featured", "zoomEnabled", "syncToIfood", "ifoodPriceLocked"]
      for (const [key, value] of formData.entries()) {
        if (key === "file") {
          continue
        }
        if (value === "null" || value === "undefined") {
          data[key] = null
        } else if (key === "price" || key === "promoPrice" || key === "featuredDiscountPrice" || key === "ifoodPrice") {
          data[key] = value === "null" ? null : parseFloat(value as string)
        } else if (booleanFields.includes(key)) {
          data[key] = value === "true" || value === "1"
        } else {
          data[key] = value
        }
      }

      const file = formData.get("file") as File | null
      if (file && file.size > 0) {
        // U-1: o arquivo vai para o Storage (service role) — antes este ramo
        // convertia o file em base64 e gravava `data:...` direto no banco
        const uploaded = await compressAndUploadImage(file, user.establishmentId, getRequestId(req))
        if (uploaded.error) {
          return NextResponse.json({ error: uploaded.error }, { status: uploaded.status ?? 400 })
        }
        data.image = uploaded.url
      }
    } else {
      data = await req.json()
    }

    // F2-001: whitelist de escalares — o restante (id, establishmentId,
    // campos alheios e nested writes) nunca chega ao Prisma.
    const updateData = pickUpdateData(data, PRODUCT_PATCH_FIELDS)

    // U-1: nenhum campo de imagem volta como data URL nem vem de host externo
    if ("image" in updateData) {
      const check = validateImageUrl(updateData.image)
      if (!check.ok) {
        return NextResponse.json({ error: check.error }, { status: check.status })
      }
      updateData.image = check.value
    }

    const product = await prisma.product.update({
      where: { id },
      data: updateData,
    })

    return NextResponse.json(product)
  } catch (error: any) {
    logger.error("product-patch", "falha em PRODUCT PATCH", { requestId: getRequestId(req), error: (error as any)?.message })
    return NextResponse.json(
      { error: error.message || "Erro ao atualizar produto" },
      { status: 500 }
    )
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { user, error } = requireEstablishment(req)
    if (error) return error

    const { id } = params

    // Verify product belongs to this establishment
    const existing = await prisma.product.findFirst({
      where: { id, establishmentId: user.establishmentId },
      select: { id: true },
    })
    if (!existing) {
      return NextResponse.json({ error: "Produto não encontrado" }, { status: 404 })
    }

    // Delete stock links first
    await prisma.productStockLink.deleteMany({ where: { productId: id } })

    // Delete the product
    await prisma.product.delete({ where: { id } })

    return NextResponse.json({ success: true })
  } catch (error: any) {
    return NextResponse.json(
      { error: error.message || "Erro ao deletar produto" },
      { status: 500 }
    )
  }
}
