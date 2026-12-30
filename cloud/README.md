# Cloud slots, and a build machine at home

Work-item slots on AWS EC2 spot instances, beside the slots on this machine (agentic plan, D9.2 and D9.3,
Phase 12.2 and 12.3; OQ-44, decided 12/21/2026: a cap of 200 USD to 1/3/2027).

They run in **their own AWS account**, never the production one (`knottyyoga-deploy`). The kernel reaches
them through the AWS CLI profile `wst-cloud` and AWS Systems Manager, with no inbound ports.

- `wst-cloud-policy.json`: the only permissions the `wst-cloud` user gets. EC2 and Systems Manager in
  us-west-2 (us-east-1 for the price list), and the one instance role, named `wst-...`, that the slots run
  under. Nothing else in the account, and no other account.
- `setup.sh`: a host's set-up, which `wst cloudSetup` copies to the host and runs there. Every step checks
  first, so it can be run again.

The owner's set-up steps are in the agentic plan doc, Phase 12, *Your steps for the cloud slots*.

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
     knottyyoga's slot `f`, cloud-2 `g`, and so on to cloud-8 `m`. A note that's there already keeps its
     `slots`, so a slot you added stays;
   - It prints the price it expects per hour and per day.
2. **`wst cloudSetup --host cloud-K`**, once per host after `cloudProvision` (30 to 60 minutes the first
   time; the host is started first if it's stopped). Copies `setup.sh` there and runs it: Docker, Node 22,
   git, ffmpeg, Claude Code, Playwright's browsers, the network and Postgres of owner.config's `test_database`, a clone for the
   slot and one for `server_components`, `workstation_tools` from GitHub, LayoutLens for the walkthroughs'
   layout scan (in `checks/python/.venv`, with its own Chromium), and the timer that powers the machine off
   after 30 idle minutes. Then it pushes the `master` of each repo in the note's `slots`, and
   server_components', from this machine's folders, and warms each slot up with a first Linux build, so the
   first gate isn't cold.
   - **On a host already set up, when its note names a slot the host hasn't,** it makes, pushes and warms only
     that slot, and leaves the others alone. A slot whose warm-up never finished counts as one it hasn't.
   - **With nothing missing,** it does the whole set-up again for every slot. If a stage or a gate is running
     there, it changes nothing and says what is at work: the whole set-up could restart its containers.
3. **`wst cloudStatus`**: the hosts AWS has, which are running, whether each is set up, and what they'd
   cost a day.
4. **`wst cloudStop [--host cloud-K]`**: stops the running hosts (or one). Their disks are kept; nothing is
   terminated. The hosts also stop themselves after 30 idle minutes.

The order the first time: `wst cloudProvision`, then `wst cloudSetup --host cloud-1` (and the same for
cloud-2 to cloud-8, one console each if you like: they don't share anything), then `wst cloudStatus`.

## Adding another app's slot to a host

A host can hold Knotty Yoga and CommunityFinder slots, side by side or one in place of the other. These steps
use cloud-1 and its letter `f`; for another host, use its own name and letter.

1. In Obsidian, open `Repos\communityfinder.md` in the Agent Work vault and check it has these two things
   (once, for all the hosts). Both are in this repo's `owners\first-owner\Repos\communityfinder.md`, to copy from:
   - the property `cloud_images: communityfinder_build:latest=server/docker/Dockerfile`, so a host builds the
     image again when its Dockerfile changes;
   - under `#### cf-linux` and `#### cf-ui-linux`, a second block that starts with ```` ```sh ````. Without
     it the gate can't run on a host: a CommunityFinder item in a cloud slot would stop at its gates.
2. Open `Hosts\cloud-1.md`. Write down what `use` says, then set `use: off`, so no new stage starts there
   during the set-up. A stage already running there carries on.
3. In the same note, add the slot to `slots`:
   - **beside Knotty Yoga's:** `slots: knottyyoga=f, communityfinder=f, server_components=f`. The two share the
     letter, so one item at a time uses it, whichever app it's for;
   - **in place of it:** `slots: communityfinder=f, server_components=f`. First check that no line of `wst listTasks`
     names slot `f`.
   - Keep `server_components` with the same letter: an item built on a honuware branch needs it.
   - A letter on one host can't be on another, and `a` to `e` are this machine's.
4. In a normal console, from any folder: `wst cloudSetup --host cloud-1`. It starts the host if it's stopped.
   It should say `already set up; adding wt/cf/f`, and end with a `set_up` line. A line starting `Careful:` means
   step 1's `sh` blocks are missing.
   - **If the host had this slot before** (you took it off `slots` and are putting it back), its files are still
     there, so it doesn't say `adding`. With a stage running there, it says `nothing to add` and changes nothing:
     the slot is ready, so go on to step 5. With nothing running, it does the whole set-up again and ends with the
     `set_up` line.
5. In `Hosts\cloud-1.md`, set `use` back to what it was.
6. In the same console: `wst hosts`. cloud-1 should show the new slot, with no `Problem:` line.

If step 4 stops part-way, run it again: it carries on with the slot that isn't finished. To take the slot away
again, delete `communityfinder=f` from `slots`; its files stay on the host's disk.

**To delete a cloud host for good**, in the EC2 console (browser): cancel its spot request first (Spot Requests,
the request tagged `wst:host`, Actions, Cancel), then terminate the instance; a persistent request whose
instance is terminated starts a new one. Then delete `Hosts\cloud-K.md`.

## A build machine at home

A PC in the house with Ubuntu Server 24.04 can be a host too. The queue uses it over SSH as it uses the cloud
hosts, and no AWS command is ever run for it: it has no price and no cap, and it stays on. How to install Ubuntu on
it, click by click, is in the plan doc *One orchestrator and many execution nodes*, 1c.5.

Both commands run in a **normal console** (no admin) on this PC, from any folder:

1. **`wst hostAdd --host build-1 --address 192.168.1.50`**, with the machine's own name and address. It writes
   `Hosts\build-1.md` with three slots (`--slots N` for another number), makes the key
   `%USERPROFILE%\.ssh\wst-build-1` for this machine alone, and adds its entry to `%USERPROFILE%\.ssh\config`.
   Then the machine asks for its password once, in the console, to take the key. The slots are for the repos whose
   note has `cloud_images`, and `server_components`; `--repos a,b` names others. Run it again when the address
   changes: it changes only that.
2. **`wst hostSetup --host build-1`**. It looks at the machine first, and says what's wrong before it changes
   anything: Ubuntu's version, free disk (300 GB), memory, `sudo`, and names, folders and ports that something else
   uses. Then it does what `cloudSetup` does, without the idle power-off, and turns off Wi-Fi power saving when the
   machine is on Wi-Fi.
   - **When `sudo` asks for a password there,** it stops and prints the one command that allows it. Run that in the
     same console, then `hostSetup` again. The command makes one file on the machine, `/etc/sudoers.d/wst`, which can
     be deleted after the set-up. A later `hostSetup`, for a new slot, needs it again.
   - **When a second router stands between the two,** it says so: a mesh unit that gives out its own addresses, say.

`wst hosts` then shows how the machine is doing. In its note, `use` says when it's filled: `first`,
`when-local-full` or `off`.

**For a fourth slot,** once `wst hosts` shows memory to spare:

1. Open `Hosts\build-1.md`. Write down what `use` says, then set `use: off`, so no new stage starts there during the
   set-up. Without it, an item could take the new slot before it's ready: `hostSetup` would then find the slot there
   and not warm it up. A stage already running there carries on.
2. In the same note, add a letter to each repo in `slots`: `app=n o p` becomes `app=n o p q`.
3. In a normal console, from any folder: `wst hostSetup --host build-1`. It should say `already set up; adding` and
   the new slot, and end with a `set_up` line and the `wst hosts` hint. If it stops part-way, run it again.
4. In `Hosts\build-1.md`, set `use` back to what it was.
