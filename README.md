# onesight

**[See what it does](https://jgermade.github.io/onesight/)**

A visual editor for the components and pages of your sites, over files that are yours. It is also an MCP server, so an
assistant such as Claude can design with you in the same files.

- You draw with components: their HTML, their styles, their properties and their examples, in a [small format](docs/format.md).
- A **project** has brands and apps. A **brand** has the colors, fonts, logos and components that its apps share.
- The code goes out to Vue, React, Svelte, Astro and [jq79](https://github.com/jgermade/jq79), while you edit if you want.
- It checks the accessibility of what you design.
- One program without anything else to install. On your computer it has no accounts and is closed to the network. In a server, each
  person enters with their account in the projects that are shared with them.

## Install

In Linux and macOS (Apple silicon), as a program or in Docker, and in Kubernetes for several people:

```sh
curl -fsSL https://github.com/jgermade/onesight/releases/latest/download/setup.sh | sh
```

It asks what to do. Run it again to update, reinstall or uninstall. It does not use `sudo`, and never deletes your designs.
Without questions, and with every option:

```sh
curl -fsSL https://github.com/jgermade/onesight/releases/latest/download/setup.sh | sh -s -- install --yes --directory ~/designs
curl -fsSL https://github.com/jgermade/onesight/releases/latest/download/setup.sh | sh -s -- --help
```

As a program, the screenshots and the accessibility check need Chrome or Chromium. The image of Docker has it. By hand:

```sh
docker run -d --name onesight --init --user "$(id -u):$(id -g)" \
  -p 127.0.0.1:4310:4310 -v ~/designs:/designs ghcr.io/jgermade/onesight
```

Leave the `127.0.0.1`: there are no accounts like this, so who reaches the port can change your designs.

In a JavaScript project, as one more dependency, with the same version for everybody:

```sh
npm install --save-dev onesight
npx onesight src/design --editor
```

## Use

```sh
onesight ~/designs --home          # every project of a directory: http://127.0.0.1:4310/
onesight src/design --editor       # one app
onesight src/design --export       # writes its code once, for a build
```

For an assistant, add the MCP server of an app, which is next to its editor:

```sh
claude mcp add --transport http onesight http://127.0.0.1:4310/acme/apps/web/-/mcp
```

## For several people

In a server, behind a proxy with HTTPS that sends `https://design.example.com` to `127.0.0.1:4310` and keeps the `Host`:

```sh
onesight ~/designs --serve --url https://design.example.com
```

The first time it prints a code, to make your account and tell it which mail server to use. People enter with a code by mail or with a
passkey: there are no passwords. An administrator creates the projects. The owners of a project add its people, as owners or as
editors, and nobody sees the projects that are not shared with them. "Your account" has tokens for assistants, each for one project.

The accounts are in `.onesight/accounts.db`, in the directory of the designs. In Docker, put the same options after the image:

```sh
docker run -d --name onesight --init --user "$(id -u):$(id -g)" \
  -p 127.0.0.1:4310:4310 -v ~/designs:/designs ghcr.io/jgermade/onesight /designs --serve --url https://design.example.com
docker logs onesight   # the code of the first time
```

In Kubernetes, with [the chart](deploy/helm/onesight/README.md), or with `setup.sh install --method helm`, which asks for what it needs:

```sh
helm install onesight oci://ghcr.io/jgermade/charts/onesight --namespace onesight --create-namespace \
  --set domain=design.example.com --set ingress.enabled=true --set ingress.className=nginx --set ingress.tlsSecret=design-example-com-tls
kubectl logs -n onesight deploy/onesight
```

A proxy has to let through images of up to 30 MB: in nginx, `client_max_body_size 32m`.

## License

[MIT](LICENSE-MIT) or [Apache 2.0](LICENSE-APACHE), as you prefer. What you design and the code that you export are yours. Each release has in
`THIRD-PARTY.txt` the licenses of what the program has inside.

---

[`STACK.md`](STACK.md) has every option, and how to build it. For agents and people who work here, the rules are in [`AGENTS.md`](AGENTS.md).
