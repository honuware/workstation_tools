# Cloud slots

Work-item slots on AWS EC2 spot instances, beside the slots on this machine (agentic plan, D9.2 and D9.3,
Phase 12.2 and 12.3; OQ-44, decided 12/21/2026: a cap of 200 USD to 1/3/2027).

They run in **their own AWS account**, never the production one (`knottyyoga-deploy`). The kernel reaches
them through the AWS CLI profile `wst-cloud` and AWS Systems Manager, with no inbound ports.

- `wst-cloud-policy.json`: the only permissions the `wst-cloud` user gets. EC2 and Systems Manager in
  us-west-2 (us-east-1 for the price list), and the one instance role, named `wst-...`, that the slots run
  under. Nothing else in the account, and no other account.
- `setup.sh`: a host's set-up, which `wst cloudSetup` copies to the host and runs there. Every step checks
  first, so it can be run again.

Mason's set-up steps are in the agentic plan doc, Phase 12, *Your steps for the cloud slots*.

## The commands

All four run in a **normal console** (no admin), from any folder, as `wst <command>`. Each first checks that
the profile `wst-cloud` reaches its own account, not the one `knottyyoga-deploy` reaches, and refuses
`--profile knottyyoga-deploy` or `--profile default` by name.

1. **`wst cloudProvision [--hosts N]`** (N is 1 to 8; 8 if left out). Makes what N hosts need, and only
   what's missing, so running it again is safe:
   - the instance role `wst-cloud-slot` (Systems Manager only) and its instance profile;
   - the security group `wst-cloud-slots`: no inbound rules, all outbound;
   - an SSH key, `%USERPROFILE%\.ssh\wst-cloud`, made here and never shown, imported as `wst-cloud`;
   - per host: a persistent spot `c7i.4xlarge` from the newest Ubuntu 24.04 image, with a 150 GB disk that
     is kept when it stops (and when AWS takes the room back: it stops, not terminates). If no zone has
     spot room, that host runs on-demand instead, and it says so;
   - the `wst-cloud` block in `%USERPROFILE%\.ssh\config`, one `Host wst-cloud-K` per host, reached
     through Systems Manager. Nothing else in that file changes;
   - the host notes `Hosts\cloud-1.md` to `Hosts\cloud-8.md` in the Agent Work vault: cloud-1 holds
     knottyyoga's slot `f`, cloud-2 `g`, and so on to cloud-8 `m`.
   - It prints the price it expects per hour and per day.
2. **`wst cloudSetup --host cloud-K`**, once per host after `cloudProvision` (30 to 60 minutes the first
   time; the host is started first if it's stopped). Copies `setup.sh` there and runs it: Docker, Node 22,
   git, ffmpeg, Claude Code, Playwright's browsers, the network `knotty-net`, Postgres 13.1, a clone for the
   slot and one for `server_components`, `workstation_tools` from GitHub, and the timer that powers the
   machine off after 30 idle minutes. Then it pushes knottyyoga's and server_components' `master` from
   this machine's folders, and warms the host up with a first Linux build, so the first gate isn't cold.
3. **`wst cloudStatus`**: the hosts AWS has, which are running, whether each is set up, and what they'd
   cost a day.
4. **`wst cloudStop [--host cloud-K]`**: stops the running hosts (or one). Their disks are kept; nothing is
   terminated. The hosts also stop themselves after 30 idle minutes.

The order the first time: `wst cloudProvision`, then `wst cloudSetup --host cloud-1` (and the same for
cloud-2 to cloud-8, one console each if you like: they don't share anything), then `wst cloudStatus`.

**To delete a host for good**, in the EC2 console (browser): cancel its spot request first (Spot Requests,
the request tagged `wst:host`, Actions, Cancel), then terminate the instance; a persistent request whose
instance is terminated starts a new one. Then delete `Hosts\cloud-K.md`.
