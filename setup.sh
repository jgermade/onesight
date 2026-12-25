#!/bin/sh
# Installs, reinstalls, updates or uninstalls onesight for the current user, as a program or in Docker, or in Kubernetes for several people.
#
#   curl -fsSL https://github.com/jgermade/onesight/releases/latest/download/setup.sh | sh
#
# Without questions:
#
#   curl -fsSL …/setup.sh | sh -s -- install --yes --directory ~/designs
#   curl -fsSL …/setup.sh | sh -s -- update --yes
#
# Your designs are never deleted.

set -eu

usage() {
  cat <<'EOF'
Usage: setup.sh [install|reinstall|update|uninstall] [options]

Without an action, it asks what to do.

  --method M         binary (default), docker or helm
  --directory DIR    where the designs are (default ~/designs)
  --port PORT        in 127.0.0.1 (default 4310)
  --version vX.Y.Z   that release, and not the latest
  --prefix DIR       binary: the program goes to DIR/bin (default ~/.local)
  --service          binary: start it with the session, with systemd
  --no-service       binary: do not
  --domain NAME      helm: the address, as design.example.com
  --namespace NAME   helm: where (default onesight)
  --ingress-class C  helm: creates an ingress of that class
  --tls-secret NAME  helm: the Secret with the certificate of the ingress
  --tls-issuer NAME  helm: the ClusterIssuer of cert-manager that gives the certificate
  -y, --yes          do not ask
EOF
}

REPO=jgermade/onesight
RELEASES="${ONESIGHT_RELEASES:-https://github.com/$REPO/releases}"
IMAGE="ghcr.io/$REPO"
CONTAINER=onesight
CHART="${ONESIGHT_CHART:-oci://ghcr.io/jgermade/charts/onesight}"
RELEASE=onesight
UNIT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/onesight.service"

ACTION='' METHOD='' DIRECTORY='' PORT='' VERSION='' SERVICE='' YES=''
DOMAIN='' NAMESPACE=onesight INGRESS_CLASS='' TLS_SECRET='' TLS_ISSUER=''
PREFIX="$HOME/.local"
WORK=''

if [ -t 2 ]; then BOLD=$(printf '\033[1m') RED=$(printf '\033[31m') PLAIN=$(printf '\033[0m'); else BOLD='' RED='' PLAIN=''; fi
say() { printf '%s\n' "$*" >&2; }
step() { say "$BOLD==>$PLAIN $*"; }
die() { say "${RED}error:$PLAIN $*"; exit 1; }
trap '[ -z "$WORK" ] || rm -rf "$WORK"' EXIT
trap 'exit 130' INT TERM

# The script itself can be coming through the standard input.
can_ask() { [ -z "$YES" ] && (: </dev/tty) 2>/dev/null; }
# ask QUESTION DEFAULT: prints the answer.
ask() {
  answer=''
  if can_ask; then
    printf '%s [%s]: ' "$1" "$2" >&2
    read -r answer </dev/tty || answer=''
  fi
  printf '%s' "${answer:-$2}"
}
confirm() { case "$(ask "$1 (y/n)" "${2:-y}")" in [yY]*) ;; *) return 1 ;; esac; }

while [ $# -gt 0 ]; do
  case "$1" in
    install|reinstall|update|uninstall) ACTION=$1 ;;
    --method|--directory|--port|--version|--prefix|--domain|--namespace|--ingress-class|--tls-secret|--tls-issuer)
      [ $# -ge 2 ] || die "$1 needs a value."
      case "$1" in
        --method) METHOD=$2 ;;
        --directory) DIRECTORY=$2 ;;
        --port) PORT=$2 ;;
        --version) VERSION=$2 ;;
        --prefix) PREFIX=$2 ;;
        --domain) DOMAIN=$2 ;;
        --namespace) NAMESPACE=$2 ;;
        --ingress-class) INGRESS_CLASS=$2 ;;
        --tls-secret) TLS_SECRET=$2 ;;
        --tls-issuer) TLS_ISSUER=$2 ;;
      esac
      shift ;;
    --service) SERVICE=yes ;;
    --no-service) SERVICE=no ;;
    -y|--yes) YES=1 ;;
    -h|--help) usage; exit ;;
    *) usage >&2; die "There is no option \"$1\"." ;;
  esac
  shift
done
case "$METHOD" in ''|binary|docker|helm) ;; *) die "The method is binary, docker or helm." ;; esac
case "$PORT" in *[!0-9]*) die "\"$PORT\" is not a port." ;; esac
case "$VERSION" in ''|v[0-9]*) ;; [0-9]*) VERSION="v$VERSION" ;; *) die "\"$VERSION\" is not a version." ;; esac
case "$VERSION" in *[!A-Za-z0-9.-]*) die "\"$VERSION\" is not a version." ;; esac
for name in "$DOMAIN" "$NAMESPACE" "$INGRESS_CLASS" "$TLS_SECRET" "$TLS_ISSUER"; do
  case "$name" in *[!a-z0-9.-]*|[.-]*|*[.-]) die "\"$name\" is not a name for Kubernetes." ;; esac
done
if [ -n "$TLS_SECRET$TLS_ISSUER" ] && [ -z "$INGRESS_CLASS" ]; then die "The certificate is of the ingress. Give --ingress-class too."; fi
PROGRAM="$PREFIX/bin/onesight"

# What is installed

has_docker() { command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; }
in_container() { docker inspect --type container --format "$1" "$CONTAINER" 2>/dev/null; }
has_container() { has_docker && in_container '{{.Id}}' >/dev/null; }
has_systemd() { command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; }
has_cluster() { command -v helm >/dev/null 2>&1 && command -v kubectl >/dev/null 2>&1 && kubectl get --raw /version --request-timeout=5s >/dev/null 2>&1; }
release_version() { helm list --namespace "$NAMESPACE" --filter "^$RELEASE\$" --output json 2>/dev/null | sed -n 's/.*"app_version":"\([^"]*\)".*/\1/p'; }
installed() {
  if [ "$1" = binary ]; then
    [ -x "$PROGRAM" ] || return 1
    "$PROGRAM" --version 2>/dev/null | sed 's/^onesight /v/'
  elif [ "$1" = helm ]; then
    has_cluster || return 1
    version=$(release_version)
    [ -n "$version" ] && echo "$version"
  else
    has_container || return 1
    in_container '{{.Config.Image}}' | sed 's/.*://'
  fi
}

# Downloads

download() { curl -fsSL --proto '=https,file' --retry 3 -o "$2" "$1"; }

find_version() {
  [ -z "$VERSION" ] || return 0
  address=$(curl -fsSLI --proto '=https' -o /dev/null -w '%{url_effective}' "$RELEASES/latest") || die "There is no release of onesight to install."
  VERSION=${address##*/}
  case "$VERSION" in v[0-9]*) ;; *) die "There is no release of onesight to install." ;; esac
}

target() {
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64|Linux-amd64) echo x86_64-unknown-linux-gnu ;;
    Linux-aarch64|Linux-arm64) echo aarch64-unknown-linux-gnu ;;
    Darwin-arm64) echo aarch64-apple-darwin ;;
    *) return 1 ;;
  esac
}

digest() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# Only the workflow of releases of the repository can sign.
SIGNER="^https://github\.com/jgermade/onesight/\.github/workflows/release\.yml@refs/(heads/main|tags/v[0-9.]+)\$"
check_signature() {
  if ! command -v cosign >/dev/null 2>&1; then
    say "    The checksums are right. To check who signed them too, install cosign."
    return 0
  fi
  download "$RELEASES/download/$VERSION/SHA256SUMS.txt.sigstore.json" "$WORK/bundle" || die "The release $VERSION has no signature."
  cosign verify-blob --bundle "$WORK/bundle" --certificate-identity-regexp "$SIGNER" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com "$WORK/sums" >/dev/null 2>&1 || die "The signature of the release $VERSION is not right. Nothing was installed."
}

install_program() {
  TARGET=$(target) || die "There is no program for $(uname -s) $(uname -m). Try --method docker."
  file="onesight-$VERSION-$TARGET.tar.gz"
  WORK=$(mktemp -d)
  step "Downloading onesight $VERSION"
  download "$RELEASES/download/$VERSION/$file" "$WORK/$file" || die "The release $VERSION could not be downloaded."
  download "$RELEASES/download/$VERSION/SHA256SUMS.txt" "$WORK/sums" || die "The release $VERSION has no checksums."
  expected=$(awk -v file="$file" '$2 == file || $2 == "*" file { print $1 }' "$WORK/sums")
  if [ -z "$expected" ] || [ "$(digest "$WORK/$file")" != "$expected" ]; then die "What was downloaded is not what was released. Nothing was installed."; fi
  check_signature
  tar -xzf "$WORK/$file" -C "$WORK" onesight
  "$WORK/onesight" --version >/dev/null || die "The program does not work in this system. Try --method docker."
  mkdir -p "$PREFIX/bin"
  # In one step: the old one can be running.
  cp "$WORK/onesight" "$PROGRAM.new"
  chmod 755 "$PROGRAM.new"
  mv -f "$PROGRAM.new" "$PROGRAM"
}

# Running it

choose_place() {
  [ -n "$DIRECTORY" ] || DIRECTORY=$(ask "Where are the designs, or where will they be?" "$HOME/designs")
  # What is typed does not go through the shell.
  # shellcheck disable=SC2088
  case "$DIRECTORY" in '~') DIRECTORY=$HOME ;; '~/'*) DIRECTORY="$HOME/${DIRECTORY#??}" ;; esac
  case "$DIRECTORY" in *[:\"%\$\\]*|*'
'*) die "The directory cannot have any of : \" % \$ \\ in its name." ;; esac
  mkdir -p "$DIRECTORY"
  DIRECTORY=$(cd "$DIRECTORY" && pwd)
  PORT=${PORT:-4310}
}

wait_for_it() {
  tries=0
  until curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 40 ] || die "onesight does not answer. Look at: $1"
    sleep 0.25
  done
  say ""
  say "onesight is at ${BOLD}http://127.0.0.1:$PORT/$PLAIN with the designs of $DIRECTORY"
}

set_service() {
  mkdir -p "$(dirname "$UNIT")"
  cat >"$UNIT" <<EOF
[Unit]
Description=onesight

[Service]
ExecStart="$PROGRAM" "$DIRECTORY" --home --port $PORT
Restart=on-failure

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --quiet onesight
  systemctl --user restart onesight
  wait_for_it "journalctl --user -u onesight"
}

run_container() {
  step "Downloading $IMAGE:$VERSION"
  docker pull "$IMAGE:$VERSION" >&2 || die "The image could not be downloaded."
  # The old one stays until the new one can start.
  if has_container; then docker rm -f "$CONTAINER" >/dev/null; fi
  docker run -d --name "$CONTAINER" --init --restart unless-stopped --user "$(id -u):$(id -g)" \
    -p "127.0.0.1:$PORT:$PORT" -v "$DIRECTORY:/designs" \
    "$IMAGE:$VERSION" /designs --home --port "$PORT" >/dev/null || die "The container did not start."
  wait_for_it "docker logs $CONTAINER"
}

# With more options, or the values of the one that is there.
apply_chart() {
  step "Installing onesight $VERSION in Kubernetes"
  helm upgrade --install "$RELEASE" "$CHART" --version "${VERSION#v}" --namespace "$NAMESPACE" --create-namespace \
    --reset-then-reuse-values --wait --timeout 5m "$@" >&2 || die "It could not be installed. Look at: kubectl get pods,events --namespace $NAMESPACE"
}

# Actions

install_binary() {
  install_program
  say "    $PROGRAM"
  case ":$PATH:" in *":$PREFIX/bin:"*) ;; *) say "    Add $PREFIX/bin to your PATH to call it by its name." ;; esac
  choose_place
  if [ -z "$SERVICE" ]; then
    SERVICE=no
    # Without somebody to ask, nothing is left running.
    if has_systemd && can_ask && confirm "Start it now, and with each session?"; then SERVICE=yes; fi
  fi
  if [ "$SERVICE" = yes ]; then
    has_systemd || die "There is no systemd for this user. The program is installed, without the service."
    set_service
  else
    say ""
    say "To start it:"
    say "  onesight \"$DIRECTORY\" --home --port $PORT"
  fi
}

install_docker() {
  choose_place
  run_container
}

install_helm() {
  say "The cluster is $(kubectl config current-context), and the namespace $NAMESPACE."
  confirm "Install it there?" || exit 0
  # Again with nothing new, it keeps what it had.
  if [ -z "$DOMAIN" ] && [ -z "$NOW" ]; then
    DOMAIN=$(ask "What will its address be? As design.example.com" "")
    case "$DOMAIN" in ''|*[!a-z0-9.-]*) die "It needs an address: --domain design.example.com" ;; esac
    if [ -z "$INGRESS_CLASS" ] && can_ask; then
      say "Classes of ingress: $(kubectl get ingressclass --output name 2>/dev/null | sed 's/.*\///' | tr '\n' ' ')"
      INGRESS_CLASS=$(ask "Create an ingress of which class? Empty for none" "")
      case "$INGRESS_CLASS" in *[!a-z0-9.-]*) die "\"$INGRESS_CLASS\" is not a name for Kubernetes." ;; esac
    fi
  fi
  set --
  if [ -n "$DOMAIN" ]; then set -- "$@" --set "domain=$DOMAIN"; fi
  if [ -n "$INGRESS_CLASS" ]; then set -- "$@" --set ingress.enabled=true --set "ingress.className=$INGRESS_CLASS"; fi
  if [ -n "$TLS_ISSUER" ]; then
    set -- "$@" --set-string "ingress.annotations.cert-manager\\.io/cluster-issuer=$TLS_ISSUER"
    TLS_SECRET=${TLS_SECRET:-onesight-tls}
  fi
  if [ -n "$TLS_SECRET" ]; then set -- "$@" --set "ingress.tlsSecret=$TLS_SECRET"; fi
  apply_chart "$@"
  # The address, and the code of the first time.
  kubectl logs --namespace "$NAMESPACE" "deploy/$RELEASE" >&2 || say "It is installed. The code of the first time is in its logs, which could not be read now."
}

update_binary() {
  install_program
  if [ -f "$UNIT" ] && has_systemd; then systemctl --user try-restart onesight; fi
}

update_docker() {
  DIRECTORY=$(in_container '{{range .Mounts}}{{if eq .Destination "/designs"}}{{.Source}}{{end}}{{end}}')
  if [ -z "$PORT" ]; then PORT=$(in_container '{{range $port, $_ := .HostConfig.PortBindings}}{{$port}}{{end}}'); PORT=${PORT%%/*}; fi
  if [ -z "$DIRECTORY" ] || [ -z "$PORT" ]; then die "The container is not one of this script. Use reinstall."; fi
  run_container
}

update_helm() { apply_chart; }

uninstall_binary() {
  if [ -f "$UNIT" ]; then
    if has_systemd; then systemctl --user disable --quiet --now onesight || true; fi
    rm -f "$UNIT"
    if has_systemd; then systemctl --user daemon-reload; fi
  fi
  rm -f "$PROGRAM"
}

uninstall_docker() {
  image=$(in_container '{{.Config.Image}}')
  docker rm -f "$CONTAINER" >/dev/null
  docker rmi "$image" >/dev/null 2>&1 || true
}

uninstall_helm() {
  helm uninstall "$RELEASE" --namespace "$NAMESPACE" --wait >&2 || die "It could not be uninstalled."
}

command -v curl >/dev/null 2>&1 || die "It needs curl."
[ "$METHOD" != docker ] || has_docker || die "Docker is not running, or this user cannot use it."
[ "$METHOD" != helm ] || has_cluster || die "It needs helm and kubectl, and a cluster that answers."

# With several, --method says which.
NOW=''
for method in ${METHOD:-binary docker helm}; do
  if NOW=$(installed "$method"); then METHOD=$method; break; fi
  NOW=''
done

if [ -z "$ACTION" ]; then
  can_ask || die "Say what to do: install, reinstall, update or uninstall."
  if [ -z "$NOW" ]; then ACTION=install; else
    say "onesight $NOW is installed ($METHOD)."
    say "  1) Update"
    say "  2) Reinstall"
    say "  3) Uninstall"
    say "  4) Nothing"
    case "$(ask 'What do you want to do?' 1)" in 1) ACTION=update ;; 2) ACTION=reinstall ;; 3) ACTION=uninstall ;; *) exit ;; esac
  fi
fi

if [ -z "$NOW" ]; then
  case "$ACTION" in update|uninstall) die "onesight is not installed." ;; esac
elif [ "$ACTION" = install ]; then
  die "onesight $NOW is installed already ($METHOD). Use update or reinstall."
fi

if [ -z "$METHOD" ]; then
  METHOD=binary
  if can_ask && { has_docker || has_cluster; }; then
    say "How do you want to install it?"
    say "  1) As a program. Screenshots and the accessibility check need Chrome or Chromium"
    if has_docker; then say "  2) In Docker, with everything"; fi
    if has_cluster; then say "  3) In Kubernetes, for several people with accounts"; fi
    case "$(ask 'Choose one' 1)" in
      1) ;;
      2) has_docker || die "Docker is not running."; METHOD=docker ;;
      3) has_cluster || die "There is no cluster."; METHOD=helm ;;
      *) die "Choose one of the numbers." ;;
    esac
  fi
fi

case "$ACTION" in
  uninstall)
    confirm "Uninstall onesight $NOW? Your designs stay" || exit 0
    "uninstall_$METHOD"
    say "onesight is uninstalled. Your designs are where they were." ;;
  update)
    find_version
    if [ "$NOW" = "$VERSION" ]; then say "onesight $NOW is the one that you have."; exit; fi
    "update_$METHOD"
    say "onesight is now $VERSION. It was $NOW." ;;
  *)
    find_version
    "install_$METHOD" ;;
esac
