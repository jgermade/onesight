# Code and API

**The API and the code become origins of data of an app**, in phase 17: see [`apps.md`](./apps.md). So 14a goes after phase 16, and where this says a view, it will be an app. `api.json` is of the
project.

Phases 13, 14 and 15. Today a web needs code of the site for two things: what an event does, as to send a form, and the data that is not in the texts. The first one can be
written in 1sight. The second one can be said, without writing the requests.

`igermade-web` only needs the first one, for its contact form. An API is tested with another web.

## Decisions

- Code in 1sight is kept **next to the design**, and is published with it, in the same pull request. An assistant can write it too.
- **Each file has one owner.** What is written in 1sight is changed in 1sight, and the export writes it with its mark. The files of the site stay as they are: 1sight never changes them.
- TypeScript, and JavaScript is valid in it. The editor marks what does not fit with the view, and saves it anyway: the site checks it when it is built.
- The code of the browser and the one of the server are **two files**, so that nothing of the server gets to a visitor by mistake.
- No keys in the design. A key has a name (`SHOP_KEY`), and its value is in the environment of the site.
- No packages at first: an export does not change the `package.json` of the site.
- The canvas runs no code, as today. "Try" is a later step, apart from the editor.
- Texts stay in the design, with their languages. The code changes the state, and the markup says what is shown.

## Code

| File in the design | Where it runs | What it has | State |
|---|---|---|---|
| `contact/contact.client.ts` | The browser of the visitor, in a web | `on`: what happens with the events that `views.json` does not say | Done |
| `team/team.code.ts` | When the web is built, or in its server | `load`, `pages` and `head`, as in the site today | 13c |

- `setCode` is an operation: it is undone, it has the revision of its view, and it follows a view that changes its name.
- An event that the code names is not in "What is left to code" any more. It is a search of its name, not a check that it works.
- For now it is only for a web of Astro. An application has its events in `team.code.ts`, of the site, and the export says that the code of the design does not go with it.
- When a view has `team.code.ts` in the design and in the site, the one of the site stays, and Export says that there are two.

## API

An API is said once for each project, in `api.json` of the design:

```json
{
  "shop": {
    "url": "https://api.example.com/v1",
    "key": { "name": "SHOP_KEY", "header": "Authorization", "before": "Bearer " },
    "requests": {
      "products": { "get": "/products?lang={language}", "gives": "Product[]" },
      "product": { "get": "/products/{id}", "gives": "Product" }
    }
  }
}
```

- A prop of a view has a new place to come from: "An API", next to "Your data", "Who goes to it" and "Changes in it". It takes a request, or a part of what it gives, and says where each param comes from.
- The answer of a request is kept as the example of the props, so the canvas works with real data without asking again. The types come from that answer, or from its OpenAPI file.
- The export writes the requests, in `api.ts`, and the `load` of each view. An address with params can take its `pages` from a request with a list.
- A web that is built asks when it is built, and one with a server on each visit. Each view can say it.
- An API with a key is only asked when the web is built or in its server. From the browser, only one without a key.
- "Loading", "empty" and "it failed" are examples of the view, as `loading` and `error` are in an application.
- To send: an event can have `{ "send": "shop.order", "with": …, "done": …, "failed": … }`, where these two are changes of the state. The form of igermade could be this, if it only had an address.
- First only REST with JSON. GraphQL and databases are asked when somebody needs them.

**The server of 1sight makes the request of the example**, so an address could be used to reach what is inside its network. An administrator lets each address in, private ones are
refused also after a redirect, and there is a limit of size and time. On a computer of one person, that person decides.

## Test web

A small shop with a public API, in this repository, next to `site`. It is only for tests, so that no real web is broken while this is made.

| What it has | What it tests |
|---|---|
| A list of products | Data when the web is built, and its images |
| The page of each product | `pages` from a request, and a title that depends on the data |
| A search | Asking from the browser, with "loading", "empty" and "it failed" |
| The stock | Data of each visit, with a server |
| An order | Sending to the API, a key that stays in the server, and errors of a field |
| A newsletter | Code of the browser with an API without a key |
| All of it in two languages | Texts of the design next to data of the API |

## Phases

| Phase | Deliverable | Done when |
|---|---|---|
| 13a. Code of the browser (**done**) | `client.ts` in the design, the editor, `setCode`, and the export to a web | An event of a web is handled without a file of the site |
| 13b. Form of igermade | Its form in the design, with its messages | `src/scripts/contact.ts` is deleted from its site, and a real message arrives |
| 14a. API that is read | `api.json`, its place in the panel, the example from an answer, and the requests in the export | The list and the pages of the products have no code |
| 15. Test web | The shop, with an API that the tests start | The table above is tested, as far as each phase gets |
| 13c. Code of the server | `code.ts` in the design | A title that depends on the data is written in 1sight |
| 14b. API that is written to | `send` in `views.json` | The order has no code |
| 13d. Try with code. **It is Preview now**, 17d in [`apps.md`](./apps.md) | "Try" runs the code of the browser, in a frame without access to the editor | The form is tried without publishing |

```mermaid
gantt
    title Code and API
    dateFormat YYYY-MM-DD
    section Code
    Code of the browser   :done, a, 2026-12-28, 2d
    Form of igermade      :active, b, after a, 1d
    section Before the API
    Phases 16 and 17a     :p, after b, 37d
    section Server
    Code of the server    :f, after e, 3d
    Try with code         :h, after g, 4d
    section API
    API that is read      :d, after p, 5d
    API that is written to :g, after f, 3d
    section Test web
    Shop                  :e, after d, 3d
```

The days are indicative. 13b needs a server of 1sight with 0.3.3 or later.

## Open questions

| Question | Before | Proposal |
|---|---|---|
| Whether `api.json` is for one app or for a brand | 14a | The project, as said in [`apps.md`](./apps.md): several apps ask the same one |
| Types from an answer can be wrong: a list that came empty, or a member that is not always there | 14a | They are proposed, and the user changes them in `types.ts`. With an OpenAPI file they come from it |
| A field with colours and completion for the code | 13d | **Done**: Monaco, confirmed by the user. It is loaded only to write code, and a touch screen has a plain field |
| Code for an application, in the design | When somebody needs it | The same file, with the same `on` |

## Risks

- 1sight becomes a code editor. It keeps the file and shows it; to write much, there is the site.
- `views.json` grows into a programming language with `send`. It has an address, values and two changes of the state, and nothing else.
- What the assistant writes goes to a web that people use. It goes in a pull request, which somebody reviews.
