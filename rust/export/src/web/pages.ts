/** Every page of the web, for `getStaticPaths` of a page `[...path].astro`. */
export async function pages(): Promise<{ params: { path: string | undefined }; props: Page }[]> {
  const found: { params: { path: string | undefined }; props: Page }[] = []
  for (const view of Object.keys(views) as View[]) {
    const { pages } = code[`./${view}/${view}.code.ts`] ?? {}
    for (const language of languages) {
      for (const params of pages ? await pages({ language, address }) : hasParams(view) ? [] : [{}]) {
        found.push({ params: { path: routeOf(view, language, params) }, props: await page(view, language, params) })
      }
    }
  }
  return found
}
