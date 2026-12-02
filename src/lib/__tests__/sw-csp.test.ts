import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import vm from "node:vm"

const requireCjs = createRequire(import.meta.url)
const ROOT = process.cwd()

/** Roda public/sw.js num contexto vm e devolve os handlers registrados. */
function loadServiceWorker() {
  const code = readFileSync(path.join(ROOT, "public", "sw.js"), "utf8")

  const listeners: Record<string, (event: any) => void> = {}
  const self: any = {
    location: {
      href: "https://app.test/sw.js?v=build-test",
      origin: "https://app.test",
    },
    addEventListener: (type: string, fn: (event: any) => void) => {
      listeners[type] = fn
    },
    skipWaiting: vi.fn(),
    clients: {
      claim: vi.fn(() => Promise.resolve()),
      matchAll: vi.fn(() => Promise.resolve([])),
      openWindow: vi.fn(),
    },
    registration: { showNotification: vi.fn(() => Promise.resolve()) },
  }

  const fetchMock = vi.fn(() =>
    Promise.resolve({ status: 200, type: "basic", clone: () => ({}) })
  )

  const cacheStore = {
    addAll: vi.fn(() => Promise.resolve()),
    put: vi.fn(() => Promise.resolve()),
  }

  const sandbox: Record<string, unknown> = {
    self,
    URL,
    console,
    fetch: fetchMock,
    caches: {
      open: vi.fn(() => Promise.resolve(cacheStore)),
      match: vi.fn(() => Promise.resolve(null)),
      keys: vi.fn(() => Promise.resolve([])),
      delete: vi.fn(() => Promise.resolve(true)),
    },
    indexedDB: { open: vi.fn(() => ({ onupgradeneeded: null, onsuccess: null, onerror: null })) },
    navigator: { userAgent: "test" },
    Date,
    JSON,
  }

  vm.runInNewContext(code, sandbox, { filename: "sw.js" })
  return { listeners, fetchMock, self }
}

function fetchEvent(request: Record<string, unknown>) {
  const respondWith = vi.fn()
  const waitUntil = vi.fn()
  return { event: { request, respondWith, waitUntil }, respondWith, waitUntil }
}

describe("public/sw.js — SW-1 (imagens cross-origin fora do Service Worker)", () => {
  let sw: ReturnType<typeof loadServiceWorker>

  beforeEach(() => {
    sw = loadServiceWorker()
  })

  it("(a) imagem cross-origin: NÃO chama respondWith nem fetch (o navegador carrega direto)", () => {
    const { event, respondWith } = fetchEvent({
      url: "https://proj-abc.supabase.co/storage/v1/object/public/images/est_1/a.webp",
      destination: "image",
      mode: "cors",
    })

    sw.listeners["fetch"](event)

    expect(respondWith).not.toHaveBeenCalled()
    expect(sw.fetchMock).not.toHaveBeenCalled()
  })

  it("qualquer outra requisição cross-origin também escapa do SW (sem respondWith)", () => {
    const { event, respondWith } = fetchEvent({
      url: "https://api.externa.example.com/v1/dados",
      destination: "empty",
      mode: "cors",
    })

    sw.listeners["fetch"](event)

    expect(respondWith).not.toHaveBeenCalled()
    expect(sw.fetchMock).not.toHaveBeenCalled()
  })

  it("imagem same-origin continua sendo respondida pelo SW (comportamento atual mantido)", async () => {
    const { event, respondWith } = fetchEvent({
      url: "https://app.test/icons/icon-192.png",
      destination: "image",
      mode: "no-cors",
    })

    sw.listeners["fetch"](event)

    expect(respondWith).toHaveBeenCalledTimes(1)
    const response = await respondWith.mock.calls[0][0]
    expect(response.status).toBe(200)
  })

  it("rota same-origin /api/ segue passando pelo fetch direto do SW", async () => {
    const { event, respondWith } = fetchEvent({
      url: "https://app.test/api/orders?status=new",
      destination: "",
      mode: "cors",
    })

    sw.listeners["fetch"](event)

    expect(respondWith).toHaveBeenCalledTimes(1)
    const response = await respondWith.mock.calls[0][0]
    expect(response.status).toBe(200)
    expect(sw.fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe("next.config.js — SW-1 (connect-src com o host do Supabase)", () => {
  const savedEnv = { NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL }

  afterEach(() => {
    if (savedEnv.NEXT_PUBLIC_SUPABASE_URL === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_URL = savedEnv.NEXT_PUBLIC_SUPABASE_URL
    }
  })

  async function currentCsp(): Promise<string> {
    const nextConfig = requireCjs(path.join(ROOT, "next.config.js"))
    const rules = await nextConfig.headers()
    const header = rules[0].headers.find((h: { key: string }) => h.key === "Content-Security-Policy")
    return header.value
  }

  it("(b) com a env definida: connect-src inclui a origem do Supabase", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://proj-abc.supabase.co"
    const csp = await currentCsp()

    const connectSrc = csp
      .split(";")
      .map((d: string) => d.trim())
      .find((d: string) => d.startsWith("connect-src"))

    expect(connectSrc).toContain("https://proj-abc.supabase.co")
    expect(connectSrc).toContain("'self'")
    expect(connectSrc).toContain("https://viacep.com.br")
  })

  it("(b) sem a env: connect-src mantém o valor atual (nada é afrouxado)", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    const csp = await currentCsp()

    const connectSrc = csp
      .split(";")
      .map((d: string) => d.trim())
      .find((d: string) => d.startsWith("connect-src"))

    expect(connectSrc).toBe("connect-src 'self' https://viacep.com.br")
  })

  it("env malformada: connect-src mantém o valor atual (não afrouxa)", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "not-a-url"
    const csp = await currentCsp()

    const connectSrc = csp
      .split(";")
      .map((d: string) => d.trim())
      .find((d: string) => d.startsWith("connect-src"))

    expect(connectSrc).toBe("connect-src 'self' https://viacep.com.br")
  })
})
