import type { ServerResponse } from 'node:http'
import { z } from 'zod'

/** What one window of the editor shows. */
export const selectionSchema = z.object({
  /** Identifies the window. */
  client: z.string().max(100),
  /** When the user went to the window, to tell which one they mean. */
  used: z.number(),
  component: z.string(),
  /** Of the component, when the path of the node was right. */
  revision: z.string(),
  node: z.array(z.number().int().min(0)).nullable(),
  fixture: z.string(),
  /** Of the texts, if the project has them. */
  language: z.string().nullish(),
  /** Of the canvas, in pixels. `null` if it fills the space. */
  width: z.number().nullable(),
})
export type Selection = z.infer<typeof selectionSchema>

/** The selection of each open window. It lasts as long as the event stream of the window. */
export class Selections {
  readonly #windows = new Map<ServerResponse, { readonly client: string | null; selection?: Selection }>()

  open(stream: ServerResponse, client: string | null): void {
    this.#windows.set(stream, { client })
  }

  close(stream: ServerResponse): void {
    this.#windows.delete(stream)
  }

  set(selection: Selection): void {
    // After a reconnection, the old stream may still be here.
    const window = [...this.#windows.values()].findLast(({ client }) => client === selection.client)
    if (window) window.selection = selection
  }

  /** In the window that the user went to last. */
  current(): Selection | undefined {
    return [...this.#windows.values()].flatMap(({ selection }) => selection ?? [])
      .reduce<Selection | undefined>((last, selection) => (last && last.used > selection.used ? last : selection), undefined)
  }
}
