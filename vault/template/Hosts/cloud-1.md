---
fileClass: Host
ssh: wst-cloud-1
instance:
region: us-west-2
root: /home/ubuntu
slots: knottyyoga=f
market: spot
price_per_hour: 0.4
disk_per_month: 12
cap_usd: 200
cap_until: 2027-01-03
use: when-local-full
auto_start: true
idle_stop_minutes: 30
set_up:
---
# cloud-1

A cloud slot host: one EC2 instance (c7i.4xlarge, 150 GB gp3, Ubuntu 24.04, us-west-2) in the cloud slots' own AWS account, holding knottyyoga's slot **f**. Its shadow on this machine is `C:\Users\mason\wt\ky\f`. `wst hosts` shows every host, what each has spent, and the cap.

- **`wst cloudProvision`** writes this note when it makes the instance, and later updates only `instance`, `market` and `price_per_hour`. It also writes the `wst-cloud-1` alias into your ssh config (through Systems Manager: the host has no open ports).
- **`wst cloudSetup --host cloud-1`** (a normal console) sets the machine up and fills in `set_up`. Until then the host isn't used.
- **Yours to change:** `use` (`when-local-full`; `first` uses it before the local slots; `off` keeps it out of use), `auto_start`, `idle_stop_minutes`, and the cap.
- **The kernel writes** `spent_usd` only: the host's boot hours (from its journal) times `price_per_hour`, plus the disk by the day from its first boot. It keeps the hours themselves in its own state.
- **The cap** is shared by every host: the smallest `cap_usd` and earliest `cap_until` of the host notes hold, against what all of them have spent together. At the cap, or after `cap_until`, no cloud slot is chosen and you are told once.
- The kernel uses the AWS profile `wst-cloud` only, and refuses `knottyyoga-deploy` (production) and `default` by name. Before it starts a stopped host it checks that `wst-cloud` doesn't reach the production account.
