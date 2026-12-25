# Entities: projects, brands, apps and users

Phase 10. A user has several projects. A project has one or more brands and one or more apps.

| Phase | Deliverable | Done when |
|---|---|---|
| 10a. Projects and apps (done) | A project with several brands and apps, created and shown in the first screen | From an empty directory to an app of a brand of a project, without a terminal, and out of reach of the others |
| 10b. Users | Accounts, sessions and who can enter each project, when onesight runs in a server | Two people work in different projects of one server, and neither sees the other one |
| 10c. One address (done) | The first screen and every editor under one port | It runs behind one domain, as Docker and Helm need |

```mermaid
gantt
    title Entities
    dateFormat YYYY-MM-DD
    Projects and apps :done, a, 2027-06-15, 2d
    One address       :done, c, after a, 1d
    Users             :b, after c, 6d
```

10c goes before 10b: a session is of one address. Between them comes the first part of the distribution, for one person: the program, `setup.sh` and
Docker, without accounts and only for the machine.

## Proposal for users

Not decided. It is the way of `deploymatic`, by the same author, so that both are installed and used alike.

- On a computer nothing changes: without accounts, and only for this machine. Accounts exist only with a new
  option for servers, such as `--serve`.
- To enter: a code by mail and, after that, passkeys. No passwords. The first owner enters with a code for one use that the
  program prints when it starts.
- Three roles in each project: **owner** (people, and deleting it), **editor** (changes the design) and **reader** (only sees it). One role
  for the whole server, administrator, who creates projects and accounts.
- The files of the design stay as the source of truth, in git. SQLite has only accounts, sessions, passkeys and roles, so losing it
  loses no design.
- An MCP client in a server enters with a token of a user, for one project.

## To be decided

- The above, and with it the dependencies that it needs: `rusqlite`, and the ones of mail and passkeys that `deploymatic` has.
- The invariant that the server only listens on `127.0.0.1` would have an exception, only with that option.
- Two people in the same app at once: today the second one to save the same component is told that it changed. Whether that is enough.
- Whether the server makes commits, and in whose name.
