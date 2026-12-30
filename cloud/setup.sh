#!/usr/bin/env bash
# A slot host's set-up, run as ubuntu over ssh: a cloud one's by `wst cloudSetup` (agentic plan Phase 12.3), a machine
# at home's by `wst hostSetup` (--home).
# Every step checks first, so running it again changes only what's missing.
#
#   setup.sh install --slot wt/ky/f [--slot ...] [--repo repos/server_components ...]
#                    [--git-name NAME] [--git-email EMAIL] [--idle-minutes 30]
#                    [--network NAME --postgres CONTAINER --postgres-host NAME --postgres-image IMAGE]
#       Docker (Docker's own apt repo) with ubuntu in the docker group, Node 22, git, ffmpeg, tar,
#       Claude Code, the Docker network and the Postgres that owner.config's test_database describes (wst passes
#       the four to every command here; without them there is neither, and no name is made up), a clone for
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
#       With --home, for a machine in the house: no idle power-off, and on Wi-Fi its power saving is turned off, as it
#       can drop connections. It uses sudo, says for what, and stops at once if sudo would ask for a password.
#   setup.sh check --home [--port N ...]
#       Looks at a machine at home before anything is changed, and changes nothing. On stdout, for wst to read:
#       `machine cpus=N memory_gb=N disk_free_gb=N`, `home <folder>`, `address <ip>` for each it has, `wifi <name>` when
#       it's on Wi-Fi, and `problem <what's wrong>` for each thing in the way: Ubuntu's version, free disk, memory, sudo,
#       and names, folders and ports (--port: the slots') that something else uses already.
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

say() { echo "== $*" >&2; }

# For the tests: where the machine describes itself, and its least free disk.
SYS="${WST_SETUP_SYS:-/sys}"
MEMINFO="${WST_SETUP_MEMINFO:-/proc/meminfo}"
NEEDS_DISK_GB=300
NEEDS_MEMORY_GB=15
# Made by the first set-up of a machine at home: what's there after it is ours, not something in the way.
OURS="$HOME/.wst-host"

command="${1:-}"
[ $# -gt 0 ] && shift
slots=()
repos=()
git_name=""
git_email=""
idle_minutes=30
at_home=""
ports=()
network=""
postgres=""
postgres_host=""
postgres_image=""
while [ $# -gt 0 ]; do
  case "$1" in
    --slot) slots+=("$2"); shift 2 ;;
    --repo) repos+=("$2"); shift 2 ;;
    --git-name) git_name="$2"; shift 2 ;;
    --git-email) git_email="$2"; shift 2 ;;
    --idle-minutes) idle_minutes="$2"; shift 2 ;;
    --home) at_home=1; shift ;;
    --port) ports+=("$2"); shift 2 ;;
    --network) network="$2"; shift 2 ;;
    --postgres) postgres="$2"; shift 2 ;;
    --postgres-host) postgres_host="$2"; shift 2 ;;
    --postgres-image) postgres_image="$2"; shift 2 ;;
    *) if [ "$command" = idle-check ]; then idle_minutes="$1"; shift; else echo "setup.sh: unknown argument $1" >&2; exit 2; fi ;;
  esac
done

if [ -n "$network$postgres$postgres_host$postgres_image" ] && { [ -z "$network" ] || [ -z "$postgres" ] || [ -z "$postgres_host" ] || [ -z "$postgres_image" ]; }; then
  echo "setup.sh: --network, --postgres, --postgres-host and --postgres-image go together" >&2
  exit 2
fi
# The containers that stay up between stages; anything else running is work.
IDLE_IGNORE="^(${postgres:+$postgres|}mailpit-.*|wst-server-.*|wst-scheduler-.*|wst-worker-.*)\$"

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
  [ -n "$postgres" ] || { say "no shared Postgres: owner.config has no test_database"; return 0; }
  say "$network and $postgres_image"
  docker_ network inspect "$network" > /dev/null 2>&1 || docker_ network create --driver bridge "$network" > /dev/null
  if docker_ container inspect "$postgres" > /dev/null 2>&1; then
    docker_ start "$postgres" > /dev/null
  else
    # As the owner's own machine runs it: user and password docker. Its volume is named after it.
    docker_ run -d --name "$postgres" --network "$network" --network-alias "$postgres_host" \
      -p 127.0.0.1:5432:5432 -e POSTGRES_USER=docker -e POSTGRES_PASSWORD=docker \
      -v "${postgres%-docker}-data:/var/lib/postgresql/data" --restart unless-stopped "$postgres_image" > /dev/null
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

# Whether sudo runs without asking. An EC2 machine's does; a fresh Ubuntu Server's asks, and nobody is there to answer.
sudo_ready() { [ -z "$SUDO" ] || $SUDO -n true 2> /dev/null; }
SUDO_USES="installing packages (Docker, Node 22, git, ffmpeg), adding ubuntu to the docker group, starting Postgres, and on Wi-Fi turning its power saving off"
SUDO_ASKS="sudo asks for a password on this machine, and the set-up can't type one"

# The network devices that are Wi-Fi.
wifi_devices() {
  local dir
  for dir in "$SYS"/class/net/*/wireless; do
    if [ -d "$dir" ]; then basename "$(dirname "$dir")"; fi
  done
}

wifi_power_saving_off() {
  local devices device
  devices="$(wifi_devices)"
  [ -n "$devices" ] || return 0
  say "Wi-Fi power saving off (it can drop connections)"
  apt_install iw
  # Now, and each time the device comes up, at a boot too.
  for device in $devices; do
    $SUDO iw dev "$device" set power_save off || say "$device can't turn its power saving off; the set-up goes on"
  done
  $SUDO mkdir -p "$ETC/udev/rules.d"
  echo 'ACTION=="add", SUBSYSTEM=="net", KERNEL=="wl*", RUN+="/usr/sbin/iw dev $name set power_save off"' \
    | $SUDO tee "$ETC/udev/rules.d/70-wst-wifi-power-saving.rules" > /dev/null
}

# What check_machine finds in the way.
problem() { echo "problem $*"; }

check_machine() {
  local id version free_gb memory_gb route device address name listening port
  id="$(. "$ETC/os-release" && echo "${ID:-}")"
  version="$(. "$ETC/os-release" && echo "${VERSION_ID:-}")"
  if [ "$id $version" != "ubuntu 24.04" ]; then
    problem "it runs ${id:-an unknown system} ${version:-}, and the set-up is for Ubuntu Server 24.04"
  fi
  free_gb=$(( $(df -Pk "$HOME" | awk 'NR==2 {print $4}') / 1024 / 1024 ))
  memory_gb=$(( $(awk '/^MemTotal:/ {print $2}' "$MEMINFO") / 1024 / 1024 ))
  echo "machine cpus=$(nproc) memory_gb=$memory_gb disk_free_gb=$free_gb"
  echo "home $HOME"
  if [ ! -f "$OURS" ] && [ "$free_gb" -lt "$NEEDS_DISK_GB" ]; then
    problem "it has $free_gb GB of disk free, and needs $NEEDS_DISK_GB. If the disk is larger than that, Ubuntu's installer left part of it unused: on the machine, \`sudo lvextend -l +100%FREE /dev/ubuntu-vg/ubuntu-lv\`, then \`sudo resize2fs /dev/ubuntu-vg/ubuntu-lv\`"
  fi
  if [ "$memory_gb" -lt "$NEEDS_MEMORY_GB" ]; then problem "it has $memory_gb GB of memory, and one slot needs $NEEDS_MEMORY_GB"; fi
  sudo_ready || problem "$SUDO_ASKS (it's for $SUDO_USES)"

  for address in $(hostname -I 2> /dev/null); do echo "address $address"; done
  route="$(ip route show default 2> /dev/null | head -1 || true)"
  device="$(sed -n 's/.* dev \([^ ]*\).*/\1/p' <<< "$route")"
  if [ -n "$device" ] && [ -d "$SYS/class/net/$device/wireless" ]; then echo "wifi $device"; fi

  # After the first set-up, all of these are its own.
  [ ! -f "$OURS" ] || return 0
  for name in wt repos workstation_tools wst-state Obsidian; do
    if [ -n "$(ls -A "$HOME/$name" 2> /dev/null)" ]; then problem "the folder $HOME/$name is there already, with something in it"; fi
  done
  for name in "$LIB" "$ETC/systemd/system/wst-idle.timer"; do
    if [ -e "$name" ]; then problem "$name is there already: it was set up as a cloud host once, and would power itself off"; fi
  done
  if command -v docker > /dev/null 2>&1 && sudo_ready; then
    if [ -n "$postgres" ] && docker_ container inspect "$postgres" > /dev/null 2>&1; then problem "a container named $postgres is there already"; fi
    if [ -n "$network" ] && docker_ network inspect "$network" > /dev/null 2>&1; then problem "a Docker network named $network is there already"; fi
  fi
  listening="$(ss -ltnH 2> /dev/null | awk '{print $4}' | sed 's/.*://' | sort -u || true)"
  for port in 5432 "${ports[@]}"; do
    if grep -qx "$port" <<< "$listening"; then problem "something listens on port $port already"; fi
  done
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
ExecStart=/bin/bash $LIB/setup.sh idle-check $idle_minutes${postgres:+ --network $network --postgres $postgres --postgres-host $postgres_host --postgres-image $postgres_image}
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
    docker_ run --rm --name "wst-warm-$letter" ${network:+--network "$network"} \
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
    if [ -n "$at_home" ]; then
      say "this uses sudo for: $SUDO_USES"
      sudo_ready || { echo "setup.sh: $SUDO_ASKS. Nothing was changed." >&2; exit 3; }
    fi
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
      if [ -n "$at_home" ]; then touch "$OURS"; fi
      install_packages
      install_docker_pieces
      install_clones
      if [ -n "$at_home" ]; then wifi_power_saving_off; else install_idle_timer; fi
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
  check)
    [ -n "$at_home" ] || { echo "setup.sh check is for a machine at home: --home" >&2; exit 2; }
    check_machine
    ;;
  *)
    echo "setup.sh takes install, warm, check or idle-check" >&2
    exit 2
    ;;
esac
