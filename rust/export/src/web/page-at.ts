/** The page that somebody asks for. A `Response` is for the browser as it is: `load` throws it to send the user to another place. */
export async function pageAt(astro: AstroGlobal): Promise<Page | Response> {
  const lost = (Object.keys(views) as string[]).find((view) => view === 'not-found') as View | undefined
  const found = viewAt(astro.url.pathname + astro.url.search)
  try {
    if (found && found.view !== lost) return await page(found.view, found.language, found.params, astro)
  } catch (error) {
    // Without a body, it is this web that says that there is nothing.
    if (!(error instanceof Response)) throw error
    if (error.status !== 404 || error.body) return error
  }
  if (!lost) return new Response(null, { status: 404 })
  astro.response.status = 404
  return page(lost, languageOf(astro.url), {}, astro)
}
