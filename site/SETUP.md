# Setting up the review website

For the owner, with Claude, in an ordinary session: a work item's session can't use AWS. Nothing here has been run against AWS yet. It takes one small instance, one private bucket, the domain `honuware.dev`, and a GitHub sign-in. Until step 6 the pipeline behaves as it always has.

Write down as you go: the **region**, the **bucket's name**, and the instance's **address**.

## 1. The bucket

In the `honuware-build` account, S3, **Create bucket**:

1. A name with only small letters, digits and `-` (no dots), in the region the instance will be in.
2. **Block all public access:** on, all four. **Versioning:** off, so that a deleted recording is gone. **Encryption:** as offered (SSE-S3).
3. No bucket policy, no website hosting, and no CORS.

The site deletes a recording when its item is taken down, so no expiry rule is needed. One that deletes by age would take recordings from an item that still waits.

## 2. The instance's role

IAM, **Create role**, for **EC2**, named `review-site`, with one inline policy and nothing else (put the bucket's name in):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], "Resource": "arn:aws:s3:::BUCKET/media/*" }
  ]
}
```

That role is all the site can do in AWS. No key is written on the instance.

## 3. The instance

EC2, **Launch instance**:

1. Ubuntu Server 24.04 LTS, 64-bit Arm; `t4g.micro`; 10 GB of gp3, encrypted.
2. A key pair of its own, for `ssh`.
3. A security group of its own: 80 and 443 from anywhere (IPv4 and IPv6), and 22 from **My IP** only.
4. **Advanced:** the instance profile `review-site`; metadata version **V2 only**, hop limit 1.
5. An **Elastic IP**, associated with it.

## 4. The domain and the GitHub sign-in

1. At the domain's registrar or DNS, an `A` record for `honuware.dev` with the Elastic IP. Wait until `nslookup honuware.dev` answers with it: Caddy gets the certificate only then.
2. On GitHub, **Settings, Developer settings, OAuth Apps, New OAuth App**:
   - Homepage URL: `https://honuware.dev`
   - Authorization callback URL: `https://honuware.dev/sign-in/back`
   - Device flow: off
3. **Generate a new client secret.** Keep the page open for step 5: the secret shows once. Never paste it in a chat.

## 5. This PC's token, and the site

1. In a normal console on this PC: `wst saveReviewSite https://honuware.dev`. It makes this PC's token and prints its hash. The token stays here, and the hash is no secret. *From now on the tick tries the site, and tells you if it doesn't answer for half an hour. If you stop here for the day, delete `%USERPROFILE%\.wst\review_site.json` and start again from this step.*
2. Copy the site to the instance, from the `workstation_tools` folder:

   ```
   scp -i <key file> -r site ubuntu@<address>:
   ```

3. On the instance (`ssh -i <key file> ubuntu@<address>`), then type GitHub's client id and secret when asked:

   ```
   sudo bash site/setup/setup.sh --domain honuware.dev --bucket <bucket> --region <region> --pc-token-hash <hash>
   ```

   It ends with "The site runs."

## 6. Who may sign in

1. Open `https://api.github.com/users/<your login>` and copy the number after `"id"`.
2. On this PC: `wst reviewPeople add <your login> --id <the number> --name <your name>`.

The list is this PC's. The site gets a copy each minute and can't change it. `wst reviewPeople` shows it, and `wst reviewPeople remove <login>` takes someone off: they're out within a minute or so. The one role today is `owner`, which may do everything.

## 7. A passkey for each device you sign off from

A sign-off is signed by your device, after your fingerprint, face or PIN. Without a passkey you can read, comment and tick, but not sign off. On each device:

1. Sign in on the site, open **Passkeys**, type what to call the device, and press **Add a passkey**. Approve it on the device. Expect: a short code, like `K7QF-2M9X`, and **Not confirmed yet**.
2. On this PC, in a normal console: `wst reviewPasskeys confirm <the code>`. Expect: **Confirmed**, with your name and the device's.
3. Open **Passkeys** again in a minute or two. Expect: **Confirmed: it signs your sign-offs.**

Devices that share their passkeys (an iPhone and a Mac with one Apple account, say) need only one. `wst reviewPasskeys` lists the confirmed ones. `wst reviewPasskeys remove <code>` stops one at once: do it for a phone you lose. The list is this PC's: the site gets a copy and can't change it.

## 8. Check it

1. In a private window, open `https://honuware.dev`. Expect: **Sign in**, and nothing else.
2. Sign in. Expect: what waits for you, within a minute or two. The first time, every waiting item's recording is sent.
3. Open an item and play its recording. Then copy the video's address (`https://honuware.dev/media/…`) into another private window. Expect: **Sign in**.
4. Send a comment on an item. Expect: within a minute or two, **Done. It's in the note.** on the page, and the line in the note.
5. From your phone, with Wi-Fi off: the same, and sign one item off. Expect: the phone asks for your fingerprint, face or PIN; within a minute or two **Done. Signed off: it merges next.**, and a message that names the item.

## Afterwards

- **A new version of the site:** steps 5.2 and 5.3 again. `sudo bash site/setup/setup.sh` with no options keeps every setting; it also takes the newest node 22.
- **A new GitHub secret:** the same with `--github`. **A new token for this PC:** `wst saveReviewSite` again, then the script with `--pc-token-hash`.
- **Another address for the site:** a passkey is good for one address only. Remove the old ones, then add and confirm each device again.
- **What it says when something is wrong:** `journalctl -u review-site -n 50` and `journalctl -u caddy -n 50` on the instance.
- **Backups:** none are needed. The pages and the list are sent again by this PC, and this PC has the list of passkeys and its own record of every answer it collected (`review-answers.jsonl`). A new instance starts empty: empty the bucket too, since it no longer knows what's in it.
- **To turn it off:** delete `%USERPROFILE%\.wst\review_site.json`. The next tick makes no call, and everything goes on in Obsidian.

## What it can and can't do

- **The site can't change anything by itself.** This PC collects answers, and checks each one again before it writes it.
- **It can't sign off by itself.** This PC takes a sign-off only with the signature of a passkey confirmed here, for that item and that commit, and takes each signature once. It works all of that out itself, and never goes by the site's word.
- **What this PC can't check** is what the site showed you. Your device's prompt doesn't say which item is signed. Someone who took over the instance could show you one item, and ask for the signature on another, while you're signing off. So a message after each sign-off names the item that was taken, at any hour. If it isn't the one you meant, untick `signed_off` in its note at once: its merge starts within minutes.
- **The code of a new passkey** comes from the site's page too. Someone who already had the instance when you add a device could show you the code of a passkey of theirs. Confirm a code only when you have just added that device yourself. If the device then can't sign off, though its code was confirmed, remove that passkey and look at the instance.
- **Comments and ticks** need no passkey: someone who took over the instance could send those in your name. A comment is work for Claude, and merges nothing by itself.
- That's why the site has an instance of its own, with no other use, no keys, and updates that install themselves.
- **A link to a recording** works for 15 minutes, for anyone who has it. The site gives one only to someone signed in.

## On this machine, with made-up items

`node --experimental-strip-types core\scripts\review-local.ts` runs the real site at `http://localhost:8471`, with made-up items and a stand-in for GitHub. (At `127.0.0.1` a browser gives no passkey.) `http://127.0.0.1:8472/desk` stands in for this PC: it shows the notes and the messages, confirms a passkey, changes an item's code, writes a comment as if in Obsidian, and has the site make up a sign-off. It touches nothing real.
