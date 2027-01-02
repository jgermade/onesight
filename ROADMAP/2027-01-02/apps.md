# Components and apps

Phases 16 and 17. Today there are components, views, a map and an app, which is the whole project of the site. The user does not find it intuitive, and it has a cost: only a view can remember
something, so every page of `igermade` repeats that its menu and its languages start closed, and the four events that open and close them.

There are only two things now: **components**, which are seen, and **apps**, which are done. An app can have others inside. Views go away as a third one.

## Components and apps

| | Component | App |
|---|---|---|
| What it is | A piece that is seen | Something that is done: a form of several steps, a web with a menu, what a dialog has |
| What it remembers | Its own: open or closed, the mask of a field | The state where it is, and the data that it keeps while it lasts |
| What goes inside | Components | Components and apps |
| A map | No | Its own one, of its states |
| Data, API and code | No | It says what it needs and what it asks for, not from where |

The rule to choose: **with steps, sections or data of its own, it is an app. If not, it is a component.**

- **From outside, both are used alike.** They receive data and tell what happens ("finished", "cancelled"). An app does not know where it is, so the same one goes in a page or in a dialog.
- A component does not name an app. It has a slot, and whoever uses it puts the app there: a dialog, or the frame of a web. So a component never depends on an app.
- An app cannot be inside itself, not even through others.
- A web is an app that is published. Any other one can be published too.

## The catalogs

Each project has two: one of components, and one of apps. They take the place of "New app", with its own components, and of the components of a brand.

- Who uses each one is always seen, and what nobody uses too.
- A brand stays, and is only the look: colors, fonts, logos and the values of the design. Each app that is published has one. The components that a brand has
  today go to the project. If two have the same name and are not the same, both are kept and one is renamed. Sharing components between projects is for later, as a library and not through a brand.

## An app is a machine of states

The states of an app, and the events that take from one to another, are its map. For the contact form of `igermade`:

```mermaid
stateDiagram-v2
    [*] --> writing
    writing --> sending: send
    sending --> sent: done
    sending --> failed: failed
    failed --> writing: again
```

- **A state is where somebody is. Data is what they have.** "In the step of the card" is a state. "What is written in the name" is data that the app keeps. With everything as a state, no map could be read.
- What is seen in a state is made in the canvas, as a view today: components and apps, in a frame that all the states of the app can share.
- A state can have an address. The sections of a web have one, and the steps of a form almost never.
- An app inside another one has its own machine. The one outside only sees what it tells.
- When a state asks for something, as `pay`, it has two ways out: it was done, or it failed.
- The editor says what is not drawn: data that is late, that fails, or that comes empty.

How it is written. The details are in `docs/format.md`. The markup of each state is the one of a view today. What it does is in `checkout/checkout.app.json`:

```json
{
  "needs": { "cart": "Product[]" },
  "keeps": { "card": "Card", "receipt": "Receipt" },
  "asks": { "pay": { "with": { "cart": "Product[]", "card": "Card" }, "gives": "Receipt" } },
  "tells": { "finished": "Receipt", "cancelled": null },
  "start": "cart",
  "states": {
    "cart": { "on": { "next": { "go": "card" } } },
    "card": { "on": { "next": { "go": "review", "keep": { "card": "$value" } } } },
    "review": { "on": { "confirm": { "go": "paying" } } },
    "paying": { "ask": "pay", "done": { "go": "thanks", "keep": { "receipt": "$value" } }, "failed": { "go": "failed" } },
    "failed": { "on": { "again": { "go": "card" } } },
    "thanks": { "on": { "close": { "tell": "finished", "value": "{receipt}" } } }
  }
}
```

There are no conditions and no expressions. What does not fit is code.

## What a component remembers

- A prop that changes inside of it: `remembers="isOpen: boolean = false"`. It has the changes that a view has today: `toggle` and `set`.
- A mask for an input: `0000 0000 0000 0000`. What it tells has no spaces of the mask. Dates, phones and cards first.
- Nothing outside can read it. If somebody has to know, it is an event.

## Data

A phase of its own, after the apps. For each place where an app is used, what it needs and what it asks for get an origin. **The app does not change.**

| Origin | For example | It gives | It does |
|---|---|---|---|
| Data that starts with a value and changes with the use | A cart, a list of tasks | yes | yes |
| An API | Products, sending a form | yes | yes |
| The app that contains it | The product that was chosen | yes | yes |
| The texts of the site | The ones of `igermade`, in its languages | yes | no |
| The address | The category in `/products/{category}` | yes | no |
| Code | What does not fit in the others | yes | yes |

- Without an origin, it works with its examples. So an app is designed and tried whole before connecting anything.
- The origin is kept by the app that uses it, in its `data.json`. For the one that is published, it is its own. So an app can have an API in a web and fixed data in another one.
- `api.json` is of the project, and not of an app: several apps ask the same one. The rest about it is in [`code-and-api.md`](./code-and-api.md), and does not change.
- The code of a view, which exists since 0.3.3, is one more origin. It becomes the exception.

## The five phases of the editor

**Components → Apps → Data → Preview → Export.** They take the place of Components, Structure and Export. It is an order and not a wizard, as today. The first screen of a project has its two catalogs.

| Phase | What is there | What is missing, with its number |
|---|---|---|
| Components | The canvas, what it receives, what it remembers, what it tells, and its examples | Examples that do not fit |
| Apps | Which app is inside of which, the map of each one, and its states in the same canvas. "Try", with the examples | States that nothing takes to, events that do nothing, cases that are not drawn |
| Data | What each app needs and asks for, where it is used, and its origin | What has no origin |
| Preview | The app working, with its data, as people will use it | Nothing of its own: it goes back to where each thing is |
| Export | Which app, with what, how it is served, its addresses and where it goes | All of the above |

The user accepted the drawings of the five, with a shop and with `igermade`, on 2027-01-02.

## Which app is inside of which

Apps has two views: **Hierarchy**, with all the apps of the project, and **States**, with the map of one. It opens in the first one.

- Each line of the hierarchy says in which state of the app above it is. An app can be in several places, and is drawn in each one; choosing it marks them all, because it is only one.
- It is worked out from what each app has inside, and is not written anywhere. It is changed by putting an app in a state, or taking it away.
- An app that is not in any place, and is not published, is listed apart.
- The list at the left is the same tree, and is the same in Apps, Data and Preview. In Data, each place of an app has its own origins. The catalog of the project stays flat, and says where each one is used.

## Preview

"Try", in Apps, goes through the states of one app with its examples. Preview is the whole thing alive: the data of its origins, and the code of the user.

- A whole web, or one app alone. In the size of a phone, a tablet or a computer, and in each language.
- **Reading and sending are chosen apart.** Reading can be real. Sending starts simulated, and real is chosen each time that Preview is opened: nobody pays by trying.
- It says in which state it is, app by app, and what has happened: events, requests and their answers. From there, one click opens that state in Apps.
- A case can be forced: it is late, it fails, it comes empty.
- **It runs apart from the editor**: in a frame of another origin, without the session of 1sight or its API. It is the only place where the code of a design runs. The canvas still runs none.
- An API with a key is asked by the server of 1sight, with the rules of [`code-and-api.md`](./code-and-api.md) about which addresses are let in. The key never gets to the frame.
- A link for somebody without an account would be useful, and is for later: it opens a design to who has it, so who can make one, and for how long, is asked before.

## What exists already

- **Nothing that was designed is lost.** A command and the editor turn a project into the new one: the web is an app, each view is one of its states with the same markup and address, a `go` takes to a
  state, and the data of a view is what the app needs.
- What only opens and closes in a view is offered as something that a component remembers. It is not done alone: it changes which component has it.
- The format gets version 2. The one of today is read to turn it, and is not written any more.
- The operations of MCP change with it. Their old names say which one to use now.

## Phases

| Phase | Deliverable | Done when |
|---|---|---|
| 16a. Components that remember (done) | `remembers` and masks, in the format, the canvas and every exporter | The header of `igermade` opens its menu, and no page says it |
| 16b. Apps in the core (done) | The format, its checks, the operations, and turning a project of today with a command | The site of 1sight is turned and its web comes out the same. `igermade` is made again from its web, and looks the same |
| 16c. The editor (done) | Opening a design with apps, turning one, the files of several apps in one project, the catalogs, the hierarchy, the map of each app, going into the ones inside, and "Try" | A checkout of six states is made and tried without writing a file |
| 16d. Applications | The machine of each app in Vue, React and Svelte, without dependencies | The checkout works alone, and inside a dialog, in the three |
| 16e. Webs | The same in Astro. A state with an address is a page; an app inside of a page runs in the browser | The form of `igermade` is an app in its web |
| 17a. Data | The phase, and the origins that are not an API | A cart is kept between two apps |
| 17b. API that is read | What 14a says, as an origin | The products of the shop have no code |
| 17c. API that is written to | What 14b says, as an origin | The order has no code |
| 17d. Preview | The frame apart, the real data, the code, and what has happened. It takes the place of 13d | The shop and the form of `igermade` are used whole without publishing, and nothing is sent without choosing it |

The test web, phase 15, goes with them: the shop starts after 16c, which was made without it, and gets an API in 17b.

```mermaid
gantt
    title Components and apps
    dateFormat YYYY-MM-DD
    section Before
    Drawings accepted              :done, z, 2027-01-02, 2d
    Form of igermade, as it is now :y, 2027-01-02, 1d
    section Components and apps
    Components that remember       :done, a, 2027-01-02, 1d
    Apps in the core               :done, b, after a z, 1d
    The editor                     :done, c, after b, 8d
    Applications                   :d, after b, 6d
    Webs                           :e, after d, 6d
    section Data
    The phase and its origins      :f, after c e, 5d
    API that is read               :g, after f, 5d
    Code of the server             :h, after g, 3d
    API that is written to         :i, after h, 3d
    Preview                        :j, after i, 6d
```

The days are indicative. The form of `igermade` (13b) does not wait: it works with what 0.3.3 has, and is turned in 16e.

## Open questions

| Question | Before | Proposal |
|---|---|---|
| What happens with two apps of today in one project | Confirmed for 16b | They share the catalogs. Two components with the same name and different content keep both, and one changes its name |
| Whether a dialog is a state of the app that opens it | 16d. 16c shows each state alone | Yes: a state that is seen over the one before |
| Whether an app starts again when somebody comes back to it | 16d | Yes, unless whoever uses it keeps it. A form that loses what was written is the case to try |

## Risks

- Preview is not the code that is exported, so something could work in one and not in the other. The tests use the shop in both, and compare them.
- The code of a design is of whoever can edit it, and Preview runs it in the browser of another person. The frame apart is what protects them, so it is made before anything else of 17d.
- It is the largest change since the editor was written again: the format, the editor, five exporters and the MCP. So it goes in parts, and each one can be published.
- The machine grows into a programming language. It has states, events and values to keep, and no conditions.
- An app inside of a page of Astro needs code in the browser. It is the part that is known the least, so 16e starts with a trial.
- Choosing between component and app can be a doubt. Turning a component into an app, when it gets a second state, has to be one button.
