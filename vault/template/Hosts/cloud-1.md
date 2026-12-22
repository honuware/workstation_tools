---
fileClass: Host
ssh: wst-cloud-1
instance:
region: us-west-2
aws_profile: wst-cloud
root: /home/ubuntu
slots: knottyyoga=k
price_per_hour: 0.4
disk_per_month: 12
disk_since:
cap_usd: 200
cap_from: 2026-12-21
cap_until: 2027-01-03
use: when-local-full
auto_start: true
idle_stop_minutes: 30
boot_hours: 0
hours_at:
spent_usd: 0
---
# cloud-1

A cloud slot host: one EC2 spot instance (c7i.4xlarge, 150 GB gp3, Ubuntu 24.04, us-west-2) in the cloud slots' own AWS account, holding knottyyoga's slot **k**. Its shadow on this machine is `C:\Users\mason\wt\ky\k`. `wst hosts` shows every host, what each has spent, and the cap.

**You fill in:** `instance` (the instance id, i-...) and `disk_since` (the day its disk was made, 2026-12-22 say), once the instance exists. `price_per_hour` is an estimate: set it a little above the spot price AWS shows for c7i.4xlarge in us-west-2, so the cap stops early rather than late. `use: off` keeps the host out of use; `first` uses it before the local slots.

**The kernel writes:** `boot_hours`, `hours_at` and `spent_usd`, from the host's boot history (`remote.ts hours`) plus the disk by the day.

**The cap** is shared by every host: the smallest `cap_usd` and earliest `cap_until` of the host notes hold, against what all of them have spent together. At the cap, or after `cap_until`, no cloud slot is chosen and you are told once.

**Never** set `aws_profile` to `knottyyoga-deploy` (production) or `default`: the kernel refuses both.

**The ssh alias**, in `%USERPROFILE%\.ssh\config` (no inbound ports: ssh goes through Systems Manager):

```
Host wst-cloud-1
  HostName i-the-instance-id
  User ubuntu
  IdentityFile ~/.ssh/wst-cloud
  ProxyCommand aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p --profile wst-cloud --region us-west-2
```

The kernel adds its own keep-alives (every 15 seconds, giving up after 8 missed) on every connection.