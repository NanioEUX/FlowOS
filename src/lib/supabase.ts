import "server-only"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"

/**
 * S-1 — cliente de servidor do Supabase Storage (service role).
 *
 * - `import "server-only"` no topo: se este módulo for importado por um
 *   componente "use client", o build quebra (o pacote lança fora da camada
 *   server). Nenhum NEXT_PUBLIC_* carrega a chave.
 * - Fail-closed: sem `SUPABASE_SERVICE_ROLE_KEY` (ou sem URL) o cliente NÃO é
 *   criado — `getSupabase()` lança `SupabaseConfigError` com mensagem clara na
 *   primeira chamada de upload (nunca no import: o módulo precisa carregar para
 *   que a rota consiga logar e responder 503).
 * - A `SUPABASE_ANON_KEY` não é mais usada: chave pública não tem permissão de
 *   escrita no storage quando a policy "Allow all" for removida.
 */

export class SupabaseConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SupabaseConfigError"
  }
}

/** Cria (ou recria) o client com a service role. Lança SupabaseConfigError se a
 * configuração obrigatória faltar. */
export function getSupabase(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || ""
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || ""

  if (!supabaseUrl) {
    throw new SupabaseConfigError("SUPABASE_URL não configurada")
  }
  if (!serviceRoleKey) {
    throw new SupabaseConfigError("SUPABASE_SERVICE_ROLE_KEY não configurada")
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}
