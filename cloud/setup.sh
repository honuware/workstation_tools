#!/usr/bin/env bash
# A cloud slot host's set-up (agentic plan Phase 12.3), run as ubuntu by `wst cloudSetup` over ssh.
# Every step checks first, so running it again changes only what's missing.
#
#   setup.sh install --slot wt/ky/f [--slot ...] [--repo repos/server_components ...]
#                    [--git-name NAME] [--git-email EMAIL] [--idle-minutes 30]
#       Docker (Docker's own apt repo) with ubuntu in the docker group, Node 22, git, ffmpeg, tar,
#       Claude Code, the network knotty-net, Postgres 13.1 as knotty-postgres-docker, a clone for
#       each slot and repo that this machine pushes into (receive.denyCurrentBranch updateInstead),
#       workstation_tools from GitHub with npm ci in core and LayoutLens in checks/python/.venv (the
#       walkthroughs' layout scan, with its own Chromium), and the idle power-off timer.
#       On a host that has some of the slots already, it makes only the others' clones: the packages, the
#       tools, the idle timer and the slots there stay as they are (a newer Docker would restart their
#       containers). It then ends with a line `adding <slot>` for each, on stdout, which wst reads to push
#       to and warm those alone. Its progress goes to stderr.
#       With no slot missing (one taken off the host's note and put back is still here), it does the whole
#       set-up again, unless something is at work on the host: then it changes nothing and prints
#       `at work: <what>` on stdout, which tells wst to push to and warm nothing.
#   setup.sh warm --slot wt/ky/f [--slot ...]
#       After the push, for each slot: its app's build image from the slot's server/docker/Dockerfile,
#       a first Linux build in the slot's own volume, the UI's packages and Playwright's browsers, so the
#       first gate isn't cold (design section 8, item 6). The app comes from the slot's path (pick_app).
#   setup.sh idle-check [MINUTES]
#       What the timer runs every 5 minutes: powers the machine off after MINUTES with no claude
#       process, no ssh login and no running container (Postgres, Mailpit and the slot's own
#       server and scheduler, which stay up, don't count).
#
# The tests point these at a scratch folder, and put stand-ins for apt-get, docker and the rest on PATH.
set -euo pipefail

# systemd runs the idle timer's check with no HOME (12/22: every check failed on "HOME: unbound variable",
# so cloud-1 never powered itself off): the user's own home folder, from the password file.
HOME="${HOME:-$(getent passwd "$(id -un)" | cut -d: -f6)}"

ETC="${WST_SETUP_ETC:-/etc}"
LIB="${WST_SETUP_LIB:-/usr/local/lib/wst-cloud}"
SUDO="${WST_SETUP_SUDO-sudo}"
TOOLS_REMOTE="${WST_TOOLS_REMOTE:-https://github.com/honuware/workstation_tools.git}"
TOOLS="$HOME/workstation_tools"
# The containers that stay up between stages; anything else running is work.
IDLE_IGNORE='^(knotty-postgres-docker|mailpit-.*|wst-server-.*|wst-scheduler-.*|wst-worker-.*)$'

say() { echo "== $*" >&2; }

command="${1:-}"
[ $# -gt 0 ] && shift
slots=()
repos=()
git_name=""
git_email=""
idle_minutes=30
while [ $# -gt 0 ]; do
  case "$1" in
    --slot) slots+=("$2"); shift 2 ;;
    --repo) repos+=("$2"); shift 2 ;;
    --git-name) git_name="$2"; shift 2 ;;
    --git-email) git_email="$2"; shift 2 ;;
    --idle-minutes) idle_minutes="$2"; shift 2 ;;
    *) if [ "$command" = idle-check ]; then idle_minutes="$1"; shift; else echo "setup.sh: unknown argument $1" >&2; exit 2; fi ;;
  esac
done

docker_() { $SUDO docker "$@"; }
apt_install() { $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "$@" > /dev/null; }

# A clone this machine pushes into: the pushed branch checks out in place, and nothing here fetches.
clone_for_pushes() {
  local dir="$HOME/$1"
  if [ ! -d "$dir/.git" ]; then
    mkdir -p "$dir"
    git init -q -b master "$dir"
    say "made the clone $dir"
  fi
  git -C "$dir" config receive.denyCurrentBranch updateInstead
  git -C "$dir" config core.autocrlf false
}

# A slot's clone. One made here has a mark until its warm-up is done, so a set-up that
# stopped part-way still counts it as missing.
NOT_WARM=".git/wst-not-warm"
clone_slot() {
  local made=""
  [ -d "$HOME/$1/.git" ] || made=1
  clone_for_pushes "$1"
  if [ -n "$made" ]; then touch "$HOME/$1/$NOT_WARM"; fi
}

# The slots with no clone, an empty one, or a warm-up that never finished, one a line.
missing_slots() {
  local slot dir
  for slot in "${slots[@]}"; do
    dir="$HOME/$slot"
    if [ ! -d "$dir/.git" ] || [ -f "$dir/$NOT_WARM" ] || ! git -C "$dir" rev-parse --verify --quiet HEAD > /dev/null; then
      echo "$slot"
    fi
  done
}

# What builds an app, by its repo note's short_name, the folder its slots are in (wt/cf/f is cf's): the names
# dev/apps.mts and the repo notes' Linux gates use (cloud-setup.test.ts compares them). `app_filter` is a few
# quick tests of the app's own. Fails for a repo with no entry.
pick_app() {
  case "$1" in
    ky)
      app_name=knottyyoga app_image=knottyyoga_build:latest app_build=knotty_yoga_build app_tests=knottyyoga_tests
      app_programs="knottyyoga_database_helper knottyyoga_helper knottyyoga_test_helper knottyyoga_the_server"
      app_filter='ClockEdgeTest.*' ;;
    cf)
      app_name=communityfinder app_image=communityfinder_build:latest app_build=cf_build app_tests=communityfinder_tests
      app_programs="communityfinder_database_helper communityfinder_helper communityfinder_test_helper communityfinder_server"
      app_filter='AppSecretValuesTest.*' ;;
    *) return 1 ;;
  esac
}

install_packages() {
  say "packages"
  $SUDO apt-get update -qq > /dev/null
  # python3-venv and libatomic1 are LayoutLens's: its environment, and the node inside its Python Playwright.
  apt_install ca-certificates curl gnupg git ffmpeg tar jq python3-venv libatomic1
  if [ ! -f "$ETC/apt/sources.list.d/docker.list" ]; then
    say "Docker's apt repository"
    $SUDO install -m 0755 -d "$ETC/apt/keyrings" "$ETC/apt/sources.list.d"
    $SUDO curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o "$ETC/apt/keyrings/docker.asc"
    $SUDO chmod a+r "$ETC/apt/keyrings/docker.asc"
    local codename
    codename="$(. "$ETC/os-release" && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")"
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $codename stable" \
      | $SUDO tee "$ETC/apt/sources.list.d/docker.list" > /dev/null
    $SUDO apt-get update -qq > /dev/null
  fi
  apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  $SUDO usermod -aG docker "$(id -un)"
  if ! node --version 2> /dev/null | grep -q '^v22\.'; then
    say "Node 22"
    curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO bash - > /dev/null
    apt_install nodejs
  fi
  if ! command -v claude > /dev/null 2>&1; then
    say "Claude Code"
    $SUDO npm install -g --no-audit --no-fund @anthropic-ai/claude-code > /dev/null
  fi
}

install_docker_pieces() {
  say "knotty-net and Postgres 13.1"
  docker_ network inspect knotty-net > /dev/null 2>&1 || docker_ network create --driver bridge knotty-net > /dev/null
  if docker_ container inspect knotty-postgres-docker > /dev/null 2>&1; then
    docker_ start knotty-postgres-docker > /dev/null
  else
    # As server_components' database_server runs it here: user and password docker, the alias postgresql.
    docker_ run -d --name knotty-postgres-docker --network knotty-net --network-alias postgresql \
      -p 127.0.0.1:5432:5432 -e POSTGRES_USER=docker -e POSTGRES_PASSWORD=docker \
      -v knotty-postgres-data:/var/lib/postgresql/data --restart unless-stopped postgres:13.1 > /dev/null
  fi
}

install_clones() {
  say "clones"
  [ -n "$git_name" ] && git config --global user.name "$git_name"
  [ -n "$git_email" ] && git config --global user.email "$git_email"
  git config --global init.defaultBranch master
  for slot in "${slots[@]}"; do clone_slot "$slot"; done
  for repo in "${repos[@]}"; do clone_for_pushes "$repo"; done
  if [ ! -d "$TOOLS/.git" ]; then
    say "workstation_tools"
    git clone -q "$TOOLS_REMOTE" "$TOOLS"
  fi
  # The kernel pushes its own master here at dispatch (design 4.3), so the tools match its own.
  git -C "$TOOLS" config receive.denyCurrentBranch updateInstead
  npm_ci_if_changed "$TOOLS/core"
  layoutlens_if_changed "$TOOLS/checks/python"
}

# LayoutLens's own environment, .venv (packet/checks/layoutlens.mts runs .venv/bin/layoutlens), made again when
# requirements.txt changed since the last one (.venv/.wst-requirements-sha256 holds its hash, written last, so one
# that stopped part-way is made again too). Its Playwright isn't the UI's, so it has a Chromium of its own.
layoutlens_if_changed() {
  local dir="$1" want have=""
  [ -f "$dir/requirements.txt" ] || return 0
  want="$(sha256sum "$dir/requirements.txt" | cut -d' ' -f1)"
  [ -f "$dir/.venv/.wst-requirements-sha256" ] && have="$(cat "$dir/.venv/.wst-requirements-sha256")"
  if [ "$want" != "$have" ]; then
    say "LayoutLens in $dir/.venv, and its Chromium"
    python3 -m venv --clear "$dir/.venv"
    "$dir/.venv/bin/python" -m pip install -q --disable-pip-version-check -r "$dir/requirements.txt" > /dev/null
    "$dir/.venv/bin/playwright" install --with-deps chromium > /dev/null
    echo "$want" > "$dir/.venv/.wst-requirements-sha256"
  fi
}

# npm ci when package-lock.json changed since the last one (node_modules/.wst-lock-sha256 holds its hash).
npm_ci_if_changed() {
  local dir="$1" want have=""
  [ -f "$dir/package-lock.json" ] || return 0
  want="$(sha256sum "$dir/package-lock.json" | cut -d' ' -f1)"
  [ -f "$dir/node_modules/.wst-lock-sha256" ] && have="$(cat "$dir/node_modules/.wst-lock-sha256")"
  if [ "$want" != "$have" ]; then
    say "npm ci in $dir"
    (cd "$dir" && npm ci --no-audit --no-fund > /dev/null)
    mkdir -p "$dir/node_modules"
    echo "$want" > "$dir/node_modules/.wst-lock-sha256"
  fi
}

install_idle_timer() {
  say "idle power-off after $idle_minutes minutes"
  $SUDO mkdir -p "$LIB" "$ETC/systemd/system"
  $SUDO cp "$0" "$LIB/setup.sh"
  $SUDO tee "$ETC/systemd/system/wst-idle.service" > /dev/null << EOF
[Unit]
Description=Power off a wst cloud slot host after $idle_minutes idle minutes

[Service]
Type=oneshot
ExecStart=/bin/bash $LIB/setup.sh idle-check $idle_minutes
EOF
  $SUDO tee "$ETC/systemd/system/wst-idle.timer" > /dev/null << EOF
[Unit]
Description=Check every 5 minutes whether this wst cloud slot host is idle

[Timer]
OnBootSec=5min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable --now wst-idle.timer > /dev/null
}

warm_slot() {
  local slot="$1" dir="$HOME/$1" letter="${1##*/}" short logs
  short="$(basename "$(dirname "$slot")")"
  # The logs' names: Knotty Yoga's as they've always been; another app's say which, as it can have the same letter.
  if [ "$short" = ky ]; then logs="$letter"; else logs="$short-$letter"; fi
  [ -d "$dir/.git" ] || { echo "setup.sh: no clone at $dir; run install first" >&2; exit 1; }
  if [ -f "$dir/server/docker/Dockerfile" ] && ! pick_app "$short"; then
    say "no warm-up build for $slot: setup.sh's pick_app has no '$short', so its first gate builds from nothing"
  elif [ -f "$dir/server/docker/Dockerfile" ]; then
    local hash have volume="$app_name-linux-build-pinned-$letter" log="/tmp/wst-warm-$logs.log"
    hash="$(sha256sum "$dir/server/docker/Dockerfile" | cut -d' ' -f1)"
    have="$(docker_ image inspect "$app_image" --format '{{ index .Config.Labels "wst.dockerfile_sha256" }}' 2> /dev/null || true)"
    if [ "$have" != "$hash" ]; then
      say "the build image, from $slot/server/docker/Dockerfile"
      docker_ build -q -t "$app_image" --label "wst.dockerfile_sha256=$hash" -f "$dir/server/docker/Dockerfile" "$dir/server/docker" > /dev/null
    fi
    say "a first Linux build in $volume"
    # The app's Linux gate's own line (ky-linux, cf-linux: its repo note), on a few tests: it fills Conan's cache,
    # honuware's fetch and the slot's build volume. A failing test here doesn't stop the set-up.
    docker_ run --rm --name "wst-warm-$letter" --network knotty-net \
      -v "$dir/server:/src" -v honuware-conan2:/root/.conan2 -v "$volume:/build" -v wst-ccache:/ccache \
      -v "$TOOLS/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e "GATE_BUILD_FUNCTION=$app_build" \
      -e "GATE_TESTS=$app_tests" -e "GATE_PROGRAMS=$app_programs" \
      -w /src "$app_image" bash /tools/app_gate.sh "--gtest_filter=$app_filter" > "$log" 2>&1 \
      || echo "   the warm-up build ended with an error (its log: $log); the caches it filled are kept"
  fi
  if [ -f "$dir/ui/package-lock.json" ]; then
    npm_ci_if_changed "$dir/ui"
    say "Playwright's browsers and their libraries"
    (cd "$dir/ui" && npx --no-install playwright install --with-deps chromium firefox webkit > /dev/null)
    say "the UI gate's npm cache"
    docker_ pull -q node:22-bookworm > /dev/null
    docker_ run --rm -v "$dir/ui:/src:ro" -v "$TOOLS/queue/linux:/tools:ro" -v workstation-tools-npm-cache:/root/.npm \
      node:22-bookworm bash /tools/angular_gate.sh > "/tmp/wst-warm-ui-$logs.log" 2>&1 \
      || echo "   the UI warm-up ended with an error (its log: /tmp/wst-warm-ui-$logs.log)"
  fi
  rm -f "$dir/$NOT_WARM"
}

# What a stage or a gate has running here, or nothing: idle_check's signs of work without the login,
# as the set-up runs in one.
at_work() {
  local containers
  if pgrep -f '(^|/)claude( |$)|@anthropic-ai/claude-code' > /dev/null 2>&1; then
    echo "a claude process"
    return 0
  fi
  containers="$(docker_ ps --format '{{.Names}}' 2> /dev/null | grep -Ev "$IDLE_IGNORE" || true)"
  if [ -n "$containers" ]; then echo "a running container (${containers//$'\n'/, })"; fi
}

idle_check() {
  local state="${WST_IDLE_STATE:-/run/wst-idle-last-busy}" busy=""
  if pgrep -f '(^|/)claude( |$)|@anthropic-ai/claude-code' > /dev/null 2>&1; then
    busy="a claude process"
  elif pgrep -f '^sshd(-session)?: [^ ]+@' > /dev/null 2>&1; then
    busy="an ssh login"
  elif docker ps --format '{{.Names}}' 2> /dev/null | grep -Evq "$IDLE_IGNORE"; then
    busy="a running container"
  fi
  # /run is emptied at every boot, so the idle time counts from the boot, not from the last busy time before it.
  if [ -n "$busy" ] || [ ! -f "$state" ]; then
    touch "$state"
    return 0
  fi
  local idle=$(( $(date +%s) - $(stat -c %Y "$state") ))
  if [ "$idle" -ge $(( idle_minutes * 60 )) ]; then
    echo "wst-idle: idle for $(( idle / 60 )) minutes; powering off"
    systemctl poweroff
  fi
}

case "$command" in
  install)
    [ ${#slots[@]} -gt 0 ] || { echo "setup.sh install needs at least one --slot" >&2; exit 2; }
    mapfile -t missing < <(missing_slots)
    busy=""
    if [ ${#missing[@]} -eq 0 ]; then busy="$(at_work)"; fi
    if [ ${#missing[@]} -gt 0 ] && [ ${#missing[@]} -lt ${#slots[@]} ]; then
      install_docker_pieces
      say "clones"
      for slot in "${missing[@]}"; do clone_slot "$slot"; done
      for repo in "${repos[@]}"; do clone_for_pushes "$repo"; done
      say "added"
      printf 'adding %s\n' "${missing[@]}"
    elif [ -n "$busy" ]; then
      say "every slot is here, and $busy is at work: nothing changed"
      echo "at work: $busy"
    else
      install_packages
      install_docker_pieces
      install_clones
      install_idle_timer
      say "installed"
    fi
    ;;
  warm)
    [ ${#slots[@]} -gt 0 ] || { echo "setup.sh warm needs at least one --slot" >&2; exit 2; }
    for slot in "${slots[@]}"; do warm_slot "$slot"; done
    say "warm"
    ;;
  idle-check)
    idle_check
    ;;
  *)
    echo "setup.sh takes install, warm or idle-check" >&2
    exit 2
    ;;
esac
