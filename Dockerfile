# syntax=docker/dockerfile:1

# The editor, with the core in WebAssembly. It is the same for every architecture.
FROM --platform=$BUILDPLATFORM rust:1-bookworm AS web
COPY --from=node:22-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:22-bookworm-slim /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && rustup target add wasm32-unknown-unknown
WORKDIR /src
COPY rust/Cargo.lock rust/Cargo.lock
RUN cargo install --locked wasm-bindgen-cli --version "$(sed -n '/^name = "wasm-bindgen"$/{n;s/version = "\(.*\)"/\1/p}' rust/Cargo.lock)"
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages packages
# Without what is only for the tests, such as the browsers of Playwright.
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
COPY rust rust
RUN npm run core && npm run build && node rust/notices.mjs THIRD-PARTY.txt

FROM rust:1-bookworm AS program
WORKDIR /src
COPY rust rust
COPY --from=web /src/packages/editor/dist packages/editor/dist
COPY --from=web /src/packages/render/dist packages/render/dist
RUN cd rust && cargo build --release --locked -p onesight-server

FROM debian:bookworm-slim
# Chromium takes the screenshots and checks the accessibility. It needs some font for the text of each system.
RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --create-home onesight \
    && mkdir /designs && chown onesight /designs
COPY --from=program /src/rust/target/release/onesight /usr/local/bin/onesight
COPY LICENSE-MIT LICENSE-APACHE /usr/share/doc/onesight/
COPY --from=web /src/THIRD-PARTY.txt /usr/share/doc/onesight/
# It listens to the port that Docker publishes: it has to be published only in 127.0.0.1.
ENV ONESIGHT_IN_CONTAINER=1 ONESIGHT_BROWSER=/usr/bin/chromium HOME=/tmp
USER onesight
VOLUME /designs
EXPOSE 4310
ENTRYPOINT ["onesight"]
CMD ["/designs", "--home"]
