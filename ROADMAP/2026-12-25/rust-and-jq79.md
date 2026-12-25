# Rust and jq79: a second stack until it is the only one

Phase 9. The goal after it is to distribute onesight as a binary, a Docker image and a Helm chart,
with a `setup.sh` that installs, updates and uninstalls, and also as a package of npm or Cargo for
local development. That needs one program that runs anywhere, and not Node.

## How

A strangler fig with a parallel run: the new stack grows next to the old one, both get the
same input, and the old one is deleted when the new one gives the same output.

- The old stack is the reference. Until the change it only gets fixes, in both stacks.
- What the user sees does not change until 9e, so its tests are the ones that decide.
- What jq79 lacks is proposed in its repository, and not worked around here.

| Phase | Deliverable | Done when |
|---|---|---|
| 9a. Core (done) | `rust/core`, also as WebAssembly for the browser | The tests of the core, the exporters and the MCP server pass on it, and so does the comparison of both cores |
| 9b. Exporters (done) | Vue, React, Svelte, jq79 and Astro | The code of every example, and of the sites used as test bench, is identical |
| 9c. Server (done) | Files, HTTP, MCP and `--export`, with the editor in Vue on top | The tests of the editor and of the MCP server pass on it |
| 9d. Editor | First screen (done), panels (done) and, last, the canvas, in jq79 | The tests of the editor pass on it, with either server |
| 9e. Change | Node and Vue are deleted | One binary does everything that both programs did |

```mermaid
gantt
    title Rust and jq79
    dateFormat YYYY-MM-DD
    Core      :done, a, 2027-05-01, 3d
    Exporters :done, b, after a, 5d
    Server    :done, c, after b, 14d
    Editor    :d, after c, 30d
    Change    :e, after d, 3d
```

## After the change

These need decisions that are not taken yet:

- Entities: a project with one or several brands and one or several apps, and users with a role in each.
- Whether the files of a project, in git, stay as the source of truth with a server. The proposal
  is yes, with a database only for users and sessions.
- The order of the ways to install it.

## Risks

- Two stacks for a while: a fix has to be made twice.
- The size of the core in the browser: 262 KB compressed, and 59 KB in TypeScript. It is
  downloaded once, but it matters if something of it goes to a public page.
- Screenshots and the accessibility check need Chromium, which is not in the binary: an image of
  Docker has to include it, and it is larger than everything else. The program drives it through a
  pipe, which is not written for Windows yet.
- Two processes over projects of one brand do not wait for each other, as in the stack before it.
