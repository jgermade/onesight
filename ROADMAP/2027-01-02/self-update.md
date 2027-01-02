# Update from the web, and confirming that it is you

Phase 12. The decisions, and exactly where it is, are in `RECORD/2026-12-27.self-update`.

| Phase | Deliverable | Done when |
|---|---|---|
| 12a. Confirming (done) | Administrators confirm what matters with a passkey or a code by mail, as they choose | A session of somebody else cannot take the server |
| 12b. Notice (done) | Administrators see that there is a new version, with the command or the button | Server shows it, and `updateCheck: false` turns it off |
| 12c. Button (done) | `selfUpdate.enabled` in the chart: an updater checks who signed the chart and runs `helm upgrade` | An update, and one that fails and is undone, in a real k3s |
| 12d. Tests, docs and pull request (done) | Tests of the server and of the editor, STACK, README and the one of the chart | Every check of `STACK.md` passes |
| 12e. Confirming, for owners | The people of a project, where it is published, deleting it, and the passkeys of everybody | One confirmation is good for some minutes with the people of a project |

```mermaid
gantt
    title Update from the web
    dateFormat YYYY-MM-DD
    Confirming, notice and button, the code :done, a, 2026-12-27, 1d
    Tests of the server and the editor      :done, b, after a, 1d
    Trial in k3s                            :done, c, after b, 1d
    Docs and pull request                   :done, d, after c, 1d
    Confirming, for owners                  :e, after d, 2d
```

## Risks

- An update between two published releases that both have this can only be tried after two releases. Try it in a cluster that does not matter first.
- The updater can write the Secrets of its namespace, so 1sight needs one of its own.
- With `cosign` and `helm`, the image goes from 317 to 370 MB, compressed.
