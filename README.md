# onesight

A visual editor for the components and pages of your sites, over files that are yours. It is also an MCP server, so an
assistant such as Claude can design with you in the same files.

- You draw with components: their HTML, their styles, their properties and their examples, in a [small format](docs/format.md).
- A **project** has brands and apps. A **brand** has the colors, fonts, logos and components that its apps share.
- The code goes out to Vue, React, Svelte, Astro and [jq79](https://github.com/jgermade/jq79), while you edit if you want.
- It checks the accessibility of what you design.
- One program without anything else to install, for your computer: without accounts, and closed to the network.

## Install

In Linux and macOS (Apple silicon), as a program or in Docker:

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

Leave the `127.0.0.1`: there are no accounts, so who reaches the port can change your designs.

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

[`STACK.md`](STACK.md) has every option, and how to build it. For agents and people who work here, the rules are in [`AGENTS.md`](AGENTS.md).
