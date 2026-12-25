/** Minimal request/response layer over Worker messages, with progress events and hard cancellation. */

export class CancelledError extends Error {
  constructor() {
    super('Cancelled')
    this.name = 'CancelledError'
  }
}

type Pending = {
  resolve: (value: any) => void
  reject: (error: Error) => void
  onEvent?: (event: any) => void
}

export class WorkerClient {
  #worker: Worker | null = null
  #pending = new Map<number, Pending>()
  #nextId = 1
  #create: () => Worker

  constructor(create: () => Worker) {
    this.#create = create
  }

  call<R, E = unknown>(
    method: string,
    args: unknown,
    options: { onEvent?: (event: E) => void; transfer?: Transferable[] } = {},
  ): Promise<R> {
    const worker = (this.#worker ??= this.#start())
    const id = this.#nextId++
    return new Promise<R>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, onEvent: options.onEvent })
      try {
        worker.postMessage({ id, method, args }, options.transfer ?? [])
      } catch (error) {
        this.#pending.delete(id)
        reject(error as Error)
      }
    })
  }

  /** Terminates the worker. The next call starts a fresh one. */
  kill(reason: Error = new CancelledError()) {
    this.#worker?.terminate()
    this.#worker = null
    const pending = [...this.#pending.values()]
    this.#pending.clear()
    for (const p of pending) p.reject(reason)
  }

  #start() {
    const worker = this.#create()
    worker.onmessage = ({ data }) => {
      const p = this.#pending.get(data.id)
      if (!p) return
      if ('event' in data) return p.onEvent?.(data.event)
      this.#pending.delete(data.id)
      if ('error' in data) p.reject(new Error(data.error))
      else p.resolve(data.result)
    }
    worker.onerror = (e) => this.kill(new Error(e.message || 'A background worker failed to start.'))
    return worker
  }
}

type Handler = (args: any, emit: (event: unknown) => void) => Promise<{ result: unknown; transfer?: Transferable[] }>

export function serve(handlers: Record<string, Handler>) {
  const scope = self as unknown as {
    onmessage: (e: MessageEvent) => void
    postMessage: (message: unknown, transfer?: Transferable[]) => void
  }
  scope.onmessage = async ({ data: { id, method, args } }) => {
    try {
      const { result, transfer } = await handlers[method](args, (event) => scope.postMessage({ id, event }))
      scope.postMessage({ id, result }, transfer ?? [])
    } catch (error) {
      console.error(error)
      scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
    }
  }
}
