# Putting Split online

Everything here is on free plans. **Never add a payment card.** If a page asks for one, stop: you are on the wrong option.

Keep the keys private. They go only into Vercel's settings, never into this folder, GitHub, a chat or a screenshot.

Names on these websites change now and then. If a button is not where this guide says, look for the closest match.

## 1. Database: Neon

1. Go to neon.com and sign up. Choose the **Free** plan.
2. Create a project called `split`. PostgreSQL version **17**. Region **AWS Asia Pacific (Singapore)**.
3. Set the compute size to the smallest: minimum and maximum **0.25 CU**. This saves your free hours.
4. Press **Connect** and copy two addresses:
   - With **Connection pooling on**: this is `DATABASE_URL`.
   - With **Connection pooling off**: this is `DATABASE_URL_UNPOOLED`.

## 2. Sign-in and alerts: Firebase

1. Go to console.firebase.google.com and create a project. Stay on the **Spark** plan. Google Analytics: off.
2. **Authentication > Sign-in method**: turn on **Google** and **Email/Password**. Leave "Email link" off, and turn on nothing else. A new email has to open a link before it can get in, so nobody can use someone else's.
3. **Project settings > General > Your apps**: add a **Web app** called Split. Do not turn on Hosting. You see a block of settings. Write them as one line of JSON, with quotes around the names. This is `FIREBASE_WEB_CONFIG`:
   `{"apiKey":"...","authDomain":"...","projectId":"...","storageBucket":"...","messagingSenderId":"...","appId":"..."}`
4. **Project settings > Cloud Messaging > Web Push certificates**: press **Generate key pair**. This is `FIREBASE_VAPID_KEY`.
5. **Project settings > Service accounts > Generate new private key**: a file downloads. Its whole content is `FIREBASE_SERVICE_ACCOUNT`. This one is secret. Delete the file after step 3 of the next part.

**To use it on this computer**, run `npm run google` and paste the block from step 3. It saves the settings in `.env.local` and checks that everything is turned on. Check again later with `npm run google -- --check`.

### Google contacts
Google asks for contacts in the same window as the sign-in. People can leave those boxes unticked and still get in. Until this part is done, sign-in works but no contacts load.

1. Open console.cloud.google.com and choose the same project.
2. **APIs & Services > Library**: turn on **People API**.
3. **Google Auth Platform** (also called OAuth consent screen): fill in the app name and your email. Under **Data access**, add `contacts.readonly` and `contacts.other.readonly`.
4. **Google Auth Platform > Audience**: choose **External**. While it says **Testing**, only the emails you list there as test users can sign in. Press **Publish app** when friends should join.
5. Because Split reads contacts, everyone sees "Google hasn't verified this app" at sign-in. They press **Advanced**, then the link that goes on to Split. Google allows this for at most 100 people. That fits Split's limit of 100.

### Try it on an Android phone before it is online
You need a USB cable. The phone then opens the app that runs on your computer.

1. On the computer, run `npm run dev`.
2. On the phone, turn on **Developer options > USB debugging**, connect the cable and allow the computer.
3. In Chrome on the computer, open `chrome://inspect/#devices`. Press **Port forwarding**, add port `5173` with address `127.0.0.1:5173`, and tick **Enable port forwarding**.
4. In Chrome on the phone, open `http://localhost:5173`.

## 3. Website and server: Vercel

1. Go to vercel.com and sign up with GitHub. Choose the **Hobby** plan. It is for personal, non-commercial use only.
2. **Add New > Project** and choose `tejaswaroopms-hub/split`. Change nothing in the build settings.
3. Under **Environment Variables**, add these for **Production** only:

| Name | Value |
|---|---|
| `DATABASE_URL` | Neon address, pooling on |
| `DATABASE_URL_UNPOOLED` | Neon address, pooling off |
| `OWNER_EMAILS` | Your Google email. You approve everyone else. |
| `PRIVACY_CONTACT` | The email or name people can write to about privacy. **Nobody but you can sign in until this is set.** People see it in the app. |
| `FIREBASE_WEB_CONFIG` | From step 2.3 |
| `FIREBASE_VAPID_KEY` | From step 2.4 |
| `FIREBASE_SERVICE_ACCOUNT` | From step 2.5 |
| `CRON_SECRET` | A long random password, at least 32 letters and numbers. A password manager can make one. |

4. Press **Deploy**. The database tables are made by themselves.
5. **Storage > Create > Blob**: choose **Private** access and the Singapore region, and connect it to this project for Production. Vercel adds `BLOB_READ_WRITE_TOKEN` for you.
6. **Deployments**: open the menu of the newest one and press **Redeploy**, so it sees the image store.
7. Copy your address, for example `split-something.vercel.app`. In Firebase, open **Authentication > Settings > Authorised domains** and add it.

Open the address and sign in with your owner email. Friends who try to sign in appear in **Profile > People allowed**.

### Extra protection: App Check (do this once everything works)
1. At google.com/recaptcha/admin, make a **reCAPTCHA v3** key for your address. You get a site key and a secret key.
2. In Firebase, open **App Check > Apps > Split** and register reCAPTCHA v3 with the **secret** key.
3. In Vercel, add `APP_CHECK_SITE_KEY` with the **site** key, then redeploy. Check that sign-in still works. If not, remove the setting and redeploy.

### Preview links for branches (optional)
Every branch gets its own link. Without settings it shows the screens only. For a working preview, make a **branch** in Neon, and add its addresses for **Preview** in Vercel, plus `SPLIT_MIGRATE` = `1`. **Never use the real database for previews.**

## 4. Checks on real phones, before you invite anyone

- [ ] Share a real receipt from Google Pay, PhonePe and Paytm on Android. Install Split first: Chrome menu > Add to Home screen.
- [ ] Read about 10 real receipts and note how often the amount was right.
- [ ] iPhone: Safari > Share > Add to Home Screen. Pick a receipt picture inside Split.
- [ ] Sign in, load contacts and invite a friend with real Google accounts.
- [ ] Two people, then more, change one group at the same time. Everyone sees the same balances.
- [ ] Turn on alerts on both kinds of phone. Add a bill from one and see it arrive on the other.
- [ ] App lock and fingerprint or face on both kinds of phone.
- [ ] Turn on flight mode while saving a bill. It must be saved once, not twice.
- [ ] Use the app with TalkBack (Android) or VoiceOver (iPhone).
- [ ] Cancel a bill link and open it: it must not work.
- [ ] On a mid-range Android phone with 4G, Home opens in under 2.5 seconds and moving between pages is smooth.
- [ ] Practise one restore (below).

## 5. Looking after it

**Every week**, look at Usage in Vercel and Neon. Act at 70% of any limit. Split warns you about the space for receipts and the database, but it cannot see **Neon compute hours** (100 a month), so check that one yourself. It is the tightest limit. Over a limit the service stops; nobody is charged.

**Every night** Split compares all balances with the bills, saves a backup in your private store (the last 7 are kept) and tells you in Activity if something is wrong. **Once every 30 days** it also tells you how Split is doing, only as counts: settled groups, confirmed payments, answered links, disputes and receipts that were read right.

**Undo a bad release:** Vercel > Deployments > the previous one > **Promote to Production**. The database stays as it is.

**Restore a backup:** download the file from Vercel > Storage. Make a new, empty database in Neon. On this computer, in this folder:

```powershell
$env:DATABASE_URL = "address of the NEW empty database, pooling off"
npm run migrate
npx tsx scripts/restore.ts path\to\backup-file
```

It refuses to run on a database that already has data. Then put the new addresses into Vercel and redeploy.

## Working on this computer

`npm install`, then `npm run dev`, and open http://localhost:5173. It uses its own local database and a test sign-in. The test owner is `owner@example.com`.
