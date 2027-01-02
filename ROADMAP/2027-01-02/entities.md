# Entities: projects, brands, apps and users

In phase 16 a project has two catalogs, of components and of apps, and a brand is only its look: see [`apps.md`](./apps.md).

Phase 10. A user has several projects. A project has one or more brands and one or more apps.

| Phase | Deliverable | Done when |
|---|---|---|
| 10a. Projects and apps (done) | A project with several brands and apps, created and shown in the first screen | From an empty directory to an app of a brand of a project, without a terminal, and out of reach of the others |
| 10b. Users (done) | Accounts, sessions and who can enter each project, when onesight runs in a server | Two people work in different projects of one server, and neither sees the other one |
| 10c. One address (done) | The first screen and every editor under one port | It runs behind one domain, as Docker and Helm need |

```mermaid
gantt
    title Entities
    dateFormat YYYY-MM-DD
    Projects and apps :done, a, 2027-06-15, 2d
    One address       :done, c, after a, 1d
    Users             :done, b, after c, 1d
```

10c goes before 10b: a session is of one address. Between them comes the first part of the distribution, for one person: the program, `setup.sh` and
Docker, without accounts and only for the machine.

## Users

It is the way of `deploymatic`, by the same author, so that both are installed and used alike.

- On a computer nothing changes: without accounts, and only for this machine. Accounts exist only with
  `--serve --url <address>`.
- To enter: a code by mail and, after that, passkeys. No passwords. The first owner enters with a code for one use that the
  program prints when it starts.
- Two roles in each project: **owner** (people, its name, and deleting it) and **editor** (changes the design). One role for the whole server,
  administrator, who creates projects and can enter in all of them. A **reader** waits until somebody asks for it.
- The files of the design stay as the source of truth, in git. SQLite has only accounts, sessions, passkeys and roles, so losing it
  loses no design.
- An MCP client in a server enters with a token of a user, for one project.

- The server still listens on `127.0.0.1`: a proxy with TLS goes before it. Only the `Host` and `Origin` that it takes are others.
- Two people in the same app at once: the second one to save the same component is told that it changed. It is enough for now.
- The server makes no commits: the directory is of who runs it.

## Next

- A chart of Helm, for the same `--serve` (done: `deploy/helm/onesight`).
- onesight as a dependency of a Rust project, as a crate. With `npx` it is done: `npm/`.
- Whether the designs of a server go to git by themselves, and in whose name.
