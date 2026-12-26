// Generated from views.json. Do not edit.
__ADDRESSES____IMPORTS__
type Params = Record<string, unknown>
type Data = Record<string, unknown>
interface Words { title?: string | undefined; description?: string | undefined }
interface Context { language: Language; params: Params; data: Data; address: typeof address; alternates: Alternate[]__MORE__ }
/** What the code of a view may have: see the types next to it. */
interface Code {
__PAGES__  load?: (page: Context) => Data | Promise<Data>
  head?: (page: Context) => Words
}
const code = import.meta.glob<Code>('./*/*.code.ts', { eager: true })
/** What several views need, such as the ones of a header. */
const shared = import.meta.glob<{ load?: (page: Omit<Context, 'params' | 'data'> & { view: View }) => Data | Promise<Data> }>('./shared.code.ts', { eager: true })['./shared.code.ts']
const views = {
__VIEWS__} satisfies Record<View, { View: unknown; data: Record<Language, unknown>; props: readonly string[] }>

export interface Page extends Words {
  view: View
  language: Language
  address: string
  /** The same page in every language. */
  alternates: Alternate[]
  /** The component of the page, which takes the data. */
  View: (typeof views)[View]['View']
  data: any
}

/** One page. For the ones of the user that show a view, such as `404.astro`: `await page('not-found', 'en'__EXAMPLE__)`. */
export async function page<V extends View>(view: V, language: Language, params: Partial<ViewParams[V]>__GIVEN__): Promise<Page> {
  const { load, head } = code[`./${view}/${view}.code.ts`] ?? {}
  const texts = views[view].data[language]!
  const alternates = alternatesOf(view, language, params)
  const given = await shared?.load?.({ view, language, address, alternates__OWN__ }) ?? {}
  const needed = Object.fromEntries(Object.entries(given).filter(([name]) => (views[view].props as readonly string[]).includes(name)))
  const context: Context = { language, params, data: { ...texts.props, ...needed, ...params }, address, alternates__OWN__ }
  if (load) context.data = { ...context.data, ...await load(context) }
  return {
    view, language, address: address(view, language, params as never), alternates,
    title: texts.title, description: texts.description, ...head?.(context),
    View: views[view].View, data: context.data,
  }
}

__EVERY__