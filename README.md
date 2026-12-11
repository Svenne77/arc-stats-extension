# Arc Stats

Arc Stats adds Leetify, CS2 Stats, FACEIT, and Reputation above the first native showcase on Steam Community profiles. It inherits Steam’s showcase styling and supports both permanent and vanity profile URLs.

The profile name row can show the FACEIT level and progress badge, CS2 inventory estimate, Discord username, ARC badge, and trading and teammate availability. Open the gear on your own profile to edit these options or manage private bookmarks. Use the bookmark icon on another Steam profile to save it to your account.

## Install an unpacked build

Use Node.js 22 and Chrome 116 or later. Run these commands from `arc-stats-extension`.

```powershell
npm ci
npm ci --prefix functions
npm run build
```

In Chrome, open **Extensions → Manage Extensions**, turn on **Developer mode**, choose **Load unpacked**, and select `dist/chrome`. Visit a Steam profile. After rebuilding, use **Reload** on the Arc Stats extension card and refresh the Steam tabs. The build can display the Steam showcase and configuration states before a Firebase project is connected.

## Firebase setup walkthrough

The extension sends app requests to the Vercel API gateway at `www.arcstatistics.xyz`. The gateway signs and forwards the allowlisted operations to Firebase Hosting, which forwards `/api/*` to the `arc` Cloud Function. Firebase Authentication issues the session Arc Stats uses for private actions. Steam OpenID still returns to the Firebase Hosting callback. The repo already contains the Hosting rewrite, Firestore rules, indexes, and Functions source.

### 1. Create the project and enable the Firebase products

1. Open the [Firebase Console](https://console.firebase.google.com/) and select **Create a project**. Give it a name such as **Arc Stats**, then record the **Project ID** from **Project settings → General**. You can later rename the display name. The project ID is used by the CLI and the Hosting domain.
2. Select **Upgrade** in the project and choose **Blaze**. Link a Google Cloud billing account. If you set a budget in Cloud Billing, remember that budget alerts notify you about spending and charges can continue after an alert. [Firebase billing and budgets](https://firebase.google.com/docs/projects/billing/avoid-surprise-bills)
3. Go to **Build → Authentication → Get started**. Wait for the Authentication dashboard. Arc Stats uses custom sign-in through Steam, so the **Sign-in method** providers can stay at their default settings.
4. Go to **Build → Firestore Database → Create database**. Choose **Standard edition**, database ID **(default)**, and **Production mode**. The `arc-stats` project already has its default database in `eur3`, and this repo deploys both Functions to `europe-west1`. For another project, choose a compatible location and keep both Function regions and the Hosting rewrite in sync. The deployment installs this repo’s security rules and indexes. [Create Firestore](https://firebase.google.com/docs/firestore/quickstart) · [Match Functions and Firestore locations](https://firebase.google.com/docs/functions/locations)
5. Open **Build → Hosting**. Identify the default site ID and its HTTPS address, typically `https://PROJECT_ID.web.app`. The first CLI deployment publishes this repo’s site and API rewrite. Use that exact origin in both environment files. [Firebase Hosting setup](https://firebase.google.com/docs/hosting/quickstart)

**Check** that Authentication and the default Firestore database both open in the same project.

### 2. Get the project and extension identifiers

In Firebase, go to **Project settings → General → Your apps**. Register a Web app named **Arc Stats Chrome** if the project does not already have one. Its Web API key is used by the Vercel API for Firebase Auth token exchange; it is configured as a server environment variable and is not included in the extension bundle. [Register a Firebase Web app](https://firebase.google.com/docs/web/setup)

Use PowerShell to install the dependencies and create the unpacked build if you haven’t loaded it already:

```powershell
Set-Location C:\cs-stats-extension\arc-stats-extension
node --version
npm.cmd ci
npm.cmd ci --prefix functions
npm.cmd run build
```

In Chrome, open **Extensions → Manage Extensions**, turn on **Developer mode**, and use **Load unpacked** to select `dist/chrome`. Copy the 32-character **ID** from the Arc Stats card. This is the ID of Arc Stats, separate from the Chrome extension you use to connect ChatGPT. The backend uses the ID to allow Steam verification to return to the correct extension. Keep using the same unpacked folder for this ID. For deployment to multiple machines, use the Chrome manifest’s public key to pin the ID, or allowlist several IDs separated by commas. [Chrome manifest key](https://developer.chrome.com/docs/extensions/reference/manifest/key)

**Check** that you have these four public values:

| Value | Example or location |
| --- | --- |
| Firebase project ID | `arc-stats-example` from **Project settings → General** |
| Firebase Hosting HTTPS origin | `https://arc-stats-example.web.app` from **Hosting** |
| Vercel API origin | `https://www.arcstatistics.xyz` |
| Firebase Web app `apiKey` | Stored in Vercel as `ARC_FIREBASE_API_KEY` |
| Arc Stats Chrome extension ID | Arc Stats card under **Manage Extensions** |

### 3. Create the environment files

From the project directory, copy the example files once and replace the example values. Pick the actual Firebase project ID when naming the Functions file:

```powershell
$arcProject = Read-Host 'Firebase project ID'
Copy-Item .env.example .env
Copy-Item functions/.env.example "functions/.env.$arcProject"
```

In the root `.env`:

```dotenv
ARC_API_ORIGIN=https://www.arcstatistics.xyz
```

In `functions/.env.arc-stats-example`:

```dotenv
ARC_AUTH_ORIGIN=https://arc-stats-example.web.app
ARC_EXTENSION_IDS=PASTE_THE_ARC_STATS_EXTENSION_ID_HERE
ARC_STEAM_INVENTORY_DAILY_REQUEST_LIMIT=300
```

Set `ARC_API_ORIGIN` to `https://www.arcstatistics.xyz`, the canonical Vercel site origin. Keep `ARC_AUTH_ORIGIN` pointed at Firebase Hosting because Steam OpenID returns to its Firebase callback. In the Vercel project, configure `ARC_FIREBASE_ORIGIN`, `ARC_FIREBASE_API_KEY`, `ARC_EXTENSION_IDS`, and `ARC_EXTENSION_PROXY_SECRET` for Production. Configure the same randomly generated `ARC_EXTENSION_PROXY_SECRET` in Firebase Secret Manager. The proxy secret signs requests between Vercel and the Firebase Functions API; it never goes in the Chrome extension. If the Firebase Web API key has API restrictions, allow **Identity Toolkit API** and **Token Service API** (`securetoken.googleapis.com`). [Firebase API keys](https://firebase.google.com/docs/projects/api-keys)

**Check** that the Functions file matches your Firebase project, the Vercel API origin is canonical, and `ARC_AUTH_ORIGIN` matches Firebase Hosting.

### 4. Set server-side secrets

Run these commands in the same PowerShell window. Sign in with a Google account that has deployment access to the project. Each secret command prompts for its value:

```powershell
npx.cmd firebase login
npx.cmd firebase projects:list
npx.cmd firebase functions:secrets:set STEAM_API_KEY --project "$arcProject"
npx.cmd firebase functions:secrets:set LEETIFY_API_KEY --project "$arcProject"
npx.cmd firebase functions:secrets:set FACEIT_API_KEY --project "$arcProject"
npx.cmd firebase functions:secrets:set FACEIT_ANALYSER_API_KEY --project "$arcProject"
```

Use a Steam Web API key for Steam verification and Steam stats. Arc Stats sends the Leetify key in the `_leetify_key` header and uses the FACEIT server-side Data API key as a bearer token. You can enter the literal value `disabled` for Leetify or FACEIT and configure either later. CSFloat’s public listing price feed works without an API key. [Steam Web API key](https://steamcommunity.com/dev/apikey) · [Leetify API](https://api-public-docs.cs-prod.leetify.com/) · [FACEIT Data API](https://docs.faceit.com/docs/data-api/) · [Firebase secrets](https://firebase.google.com/docs/functions/config-env) · [CSFloat API guide](https://csfloatapi.com/getting-started/)

Set `FACEIT_ANALYSER_API_KEY` to a Faceit Analyser API key to enable the daily FACEIT Elo chart, Peak Elo, and 14-day Elo gains and losses when the provider has complete match history. The FACEIT Data API supplies current Elo and match timestamps but does not publish per-match Elo deltas. You can also set it to `disabled`. After changing the secret, redeploy the `arc` function. [Faceit Analyser API](https://faceitanalyser.com/docs)

**Check** that `projects:list` shows your project and each secret command reports a new secret version. Keep provider keys in Secret Manager.

### 5. Deploy the backend and test the public route

```powershell
npx.cmd firebase deploy --only firestore,functions,hosting --project "$arcProject"
```

The first deploy may prompt to enable Google Cloud services and set a retention policy for stored build images. The success output lists the Hosting URL and two Functions, `arc` and `eraseAccount`. In **Firestore Database → Indexes**, wait for the composite indexes to become enabled. In **Hosting**, open the published site and check that it shows **Arc Stats**.

Test the Hosting-to-Functions-to-Firestore path using a valid SteamID64:

```powershell
$arcOrigin = 'https://arc-stats-example.web.app'
$arcSteamId = '76561198000000000'
Invoke-RestMethod -Method Post -Uri "$arcOrigin/api/summary" -ContentType 'application/json' `
  -Body (@{ target = $arcSteamId } | ConvertTo-Json -Compress)
```

**Check** that PowerShell shows `targetId`, `positive`, `negative`, and `total`. A profile with no feedback returns zero totals. A successful response verifies the public backend path before you test sign-in. [Firebase Hosting rewrites](https://firebase.google.com/docs/hosting/functions)

### 6. Rebuild Chrome and check the detected Steam session

Run `npm.cmd run build` from the project directory. Click **Reload** on the Arc Stats card in Chrome, then refresh your own Steam profile while signed in. **My reputation** tests whether the session can be verified in the background. When verification succeeds, the private modal opens and the SteamID64 appears in **Firebase Console → Authentication → Users** and **Firestore Database → Data → users**. If Steam requires a prompt, the private action is unavailable for that session.

**Check** by closing and reopening the modal. Arc Stats reuses the verified session while the same Steam account is active. Opening the modal exercises production verification without submitting a vote.

### 7. Diagnose setup errors

| Symptom | Check |
| --- | --- |
| The extension says the backend is awaiting configuration | Confirm the root file is named `.env`, the build output references a configured origin, and you reloaded both the extension and the Steam tab. |
| `/api/summary` gives 404 or returns HTML | Check the Hosting origin, deploy target, and `/api/**` rewrite in `firebase.json`. |
| Steam verification reports an invalid extension or callback | Compare the Arc Stats Chrome ID with `ARC_EXTENSION_IDS`, and confirm both environment files use the exact same HTTPS Hosting origin. Redeploy after editing Functions settings. |
| Firebase returns `API_KEY_INVALID` or `API_KEY_SERVICE_BLOCKED` | Confirm the Web app key belongs to the deployed project and its API restrictions permit Identity Toolkit and Token Service. Rebuild after correcting `.env`. |
| Verification fails server-side | In **Google Cloud Console → Logging → Logs Explorer**, inspect the `arc` Cloud Run service. Check the Steam Web API secret if Steam account details are unavailable. Check the runtime IAM permissions below for a signing error. |
| Firestore private feedback fails even though sign-in works | Check the Firestore index build status and runtime Firestore permissions. Verify that the function and the console are using the same Firebase project. |

For `iam.serviceAccounts.signBlob` errors, enable the **IAM Service Account Credentials API**. Find the service account actually running `arc` under **Google Cloud Console → Cloud Run → arc → Security**, or query it with the optional Google Cloud CLI:

```powershell
gcloud functions describe arc --gen2 --region europe-west1 --project "$arcProject" `
  --format 'value(serviceConfig.serviceAccountEmail)'
```

In **IAM & Admin → Service Accounts**, open the signing service account’s **Permissions** and grant **Service Account Token Creator** to the runtime service account. With the default automatic signing configuration, the runtime account signs as itself. The runtime identities for `arc` and `eraseAccount` also need access to Firestore and Firebase Authentication Admin operations. Use **Cloud Datastore User** and **Firebase Authentication Admin** for missing permissions. The deployed backend uses Google-managed credentials for these operations. [Firebase custom-token permissions](https://firebase.google.com/docs/auth/admin/create-custom-tokens)

After changing a secret value, deploy **Functions** again to activate the new version. After changing only the root `.env`, build and reload the extension. The four public identifiers above are enough to fill out the config files together. Enter provider secrets yourself through the Firebase CLI prompts.

### Chrome Web Store releases

Every installation of the same Chrome Web Store listing uses that listing’s extension ID. When your listing is created, add its ID from the Developer Dashboard to `ARC_EXTENSION_IDS` in the Functions environment and redeploy Functions. You can keep your unpacked testing ID in the same comma-separated list. If you want locally loaded builds to match the Store ID, copy the listing’s public key into `ARC_EXTENSION_PUBLIC_KEY` in the root `.env` and rebuild. [Chrome extension IDs and manifest keys](https://developer.chrome.com/docs/extensions/reference/manifest/key)

Upload a ZIP with the files inside `dist/chrome` at its root. The build copies only the Chrome bundle, manifest, and required CSS and image assets into that folder. Browser users can inspect the Vercel API origin in the bundle. Firebase Web API and proxy keys, provider API keys, and Firebase Admin access stay server-side; Firestore Security Rules and Functions authorization protect private data.

## Local emulator and browser tests

Use Java 21 or later for Firestore, with the Java executable on your command path. The default local test project is `demo-arc-stats`.

```powershell
Copy-Item functions/.env.local.example functions/.env.local
Copy-Item functions/.secret.local.example functions/.secret.local
npm test
npm run test:emulator
npx playwright install chromium
npm run test:browser
```

`test:emulator` starts Authentication, Firestore, Functions, and Hosting and shuts them down after testing. `test:browser` loads the real unpacked MV3 build in a temporary Chromium profile. It uses synthetic Steam pages and Firebase emulator sessions for reputation tests. To add a read-only check on two live public Steam profiles with different themes, set `ARC_TEST_STEAM_URLS` to the two full profile URLs separated by a comma before running `test:browser`. Screenshots are written to `test-results/`.

For interactive local browsing, run `npm run emulators` in one terminal and `npm run build:emulator` in another. Load `dist/emulator` in Chrome. The emulator extension queries local aggregates and provider configuration. Steam’s official OpenID completion requires a configured HTTPS Hosting origin and Steam API key.

## Authentication and reputation

- The viewed profile ID comes from its Steam URL or profile markup. The viewer ID, name, and avatar come from the signed-in Steam Community header. Arc Stats refreshes that header from Steam on focus, while the tab is visible, and before private requests. A changed or signed-out viewer clears the previously stored extension session. The browser handles its Steam session with Steam directly. Arc Stats keeps only Firebase tokens in extension-only storage.
- The first private action tries Steam OpenID in the background using the current Steam session. The backend verifies the signed response with Steam, binds it to the expected account, registered Chrome ID, exact callback, and short-lived nonce, then redeems it once with a browser-generated verifier. Firebase issues the session for that SteamID64. The backend also checks token revocation and the matching Arc Stats account generation before private operations.
- `reputations/{targetSteamId64}` holds public aggregates. `reputations/{targetSteamId64}/votes/{voterSteamId64}` holds one private vote per verified author and recipient. Each write replaces or removes that document and adjusts totals and reason counts in the same Firestore transaction. Firestore rules allow reading a known profile summary. Private records and writes go through the Functions API.
- Authors can read and edit their own vote. Recipients can read their own paginated history and report feedback. Open reports and the linked vote version are available to moderators. Vote reasons live in `functions/shared.js` and use stable identifiers.
- Vote changes are limited to eight per minute and forty per day per verified account. OpenID starts, reports, and upstream statistics have separate limits. Provider caches contain short-lived public stats. Account deletion queues cleanup of the Firebase identity, account record, incoming and outgoing votes, reports, and related Arc Stats data. Public provider information can be obtained again from the upstream service.

## Profile tools and pricing

- Leetify provides time to damage and preaim on the public profile. Recent HS% and accuracy use paired kill and shot counts from up to 20 public matches. Leetify’s Public CS API does not expose KAST or the qualifying-round data needed to calculate it. [Leetify Public CS API](https://api-public-docs.cs-prod.leetify.com/)
- The FACEIT Elo chart plots each UTC match day’s last reported rating across the available CS2 history. Hover over the chart or focus it and use the arrow keys to see the day’s rating and net change since the preceding recorded day. Peak Elo also comes from this history. FACEIT’s Data API provides current Elo, utility damage per round, and 1v1 and 1v2 clutch statistics. Clutch percentages use wins divided by attempts where match counts are available. [FACEIT Data API](https://docs.faceit.com/api/data/) · [Faceit Analyser API](https://faceitanalyser.com/docs)
- The inventory box uses the public Steam Community CS2 inventory and listing prices from CSFloat’s public price feed. It multiplies each matched item quantity by the lowest listed CSFloat price in USD for the exact Steam market name. The count includes items without a matching quote, and the top five distinct types are ranked by price per item. If Steam rate-limits the server, the extension can read the public inventory from the Steam page with credentials omitted, request quotes by item name, and calculate the value locally. The popup identifies partial inventories if Steam pagination stops early. Complete server valuations are cached for 15 minutes and the price list for up to one hour. Set `ARC_STEAM_INVENTORY_DAILY_REQUEST_LIMIT` to adjust the server’s Steam request limit or set it to `0` to disable live inventory lookups in an environment. [CSFloat public price feed](https://csfloat.com/api/v1/listings/price-list)
- On your own profile, the settings panel opens using the detected Steam account and displays public settings until a verified session is available. Saving public settings, redeeming Supporter codes, and accessing private bookmarks require a verified session. Bookmarks under `users/{steamId64}/bookmarks` are accessible to their verified owner through Cloud Functions. [Steam browser authentication](https://partner.steamgames.com/doc/features/auth)

## Updating the sponsor showcase

Open **Firestore Database → Data → publicConfig → sponsor** in the production Firebase project. Edit this document to publish or replace the ad.

| Field | Type | Example |
|---|---|---|
| `active` | Boolean | `true` publishes the card. `false` shows “This could be your ad.” |
| `demo` | Boolean | `false` for an actual sponsor. `true` labels the card as a demo and allows the bundled ARC logo. |
| `title` | String | Sponsor name or campaign title |
| `description` | String | The sponsor’s description |
| `logoUrl` | String | Public HTTPS URL of the sponsor’s logo |
| `buttonLabel` | String | Learn more |
| `buttonUrl` | String | Public HTTPS URL for the button. The demo links to https://arcstatistics.xyz. |

Save the document and refresh a Steam profile. Changes appear without a rebuild or deployment. The placeholder also appears when the document is missing or its ad fields are incomplete. [Arc Stats Firestore console](https://console.firebase.google.com/project/arc-stats/firestore/databases/-default-/data/~2FpublicConfig~2Fsponsor)

## Membership and supporter codes

Arc Stats assigns a sequential member number the first time Steam ownership is verified. The Supporter tab shows the number and join date. Members #0001–#0100 also receive the Beta badge. A supporter gets the purple ARC logo, and the sponsor showcase is hidden on profiles they visit.

Import codes after purchase using a text file outside the repository. Put one randomly generated code on each line and use Application Default Credentials with access to the project.

```powershell
node scripts/import-supporter-codes.mjs arc-stats C:\path\to\supporter-codes.txt
```

Firestore stores a hash for each code. A successful redemption grants support and removes the available code in one transaction. Reimporting a redeemed code skips it. Codes and redemption records are restricted to the backend. The extension prompts for Steam verification on redemption if the viewer has no valid session.

The website's Stripe Checkout validates a SteamID64 and a one-time USD contribution of at least $3 before redirecting the buyer to Stripe. The `arcSupporterCheckout` Cloud Function issues Checkout Sessions for the `arc-supporter-lifetime` Stripe product and handles the signed webhook at `/webhook`. A confirmed Stripe payment and its Supporter grant are recorded in the same Firestore transaction. A recipient who hasn't used the extension yet receives the benefits after their first verified Steam sign-in.

The [sandbox checkout](https://www.arcstatistics.xyz/?checkout=sandbox#pricing) uses test Stripe credentials and writes grants to `supporterCheckoutSandboxUsers`. The real extension reads live grants from `users`. Configure `ARC_CHECKOUT_STRIPE_KEY` and `ARC_CHECKOUT_STRIPE_WEBHOOK` in Firebase Secret Manager. The Stripe destination subscribes to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`.

To switch to live payments, configure the same product ID and webhook in the live Stripe account, replace both Firebase secrets and redeploy the checkout function with `ARC_STRIPE_LIVE=true`, then build the website with `NEXT_PUBLIC_ARC_CHECKOUT_LIVE=true`. The sandbox link is intended for the sandbox configuration. Refunds and Discord roles are handled separately from the checkout grant.

## Website and Vercel API

The website can read `publicStats/usage.profilesAnalyzed` in Firestore or call its own `GET /api/public-stats` route. The count increases once for each SteamID64 confirmed by the Steam Web API after this feature was enabled. Refreshing a profile leaves the total unchanged.

The same Firestore document and API also expose `uniqueUsers`. It counts distinct signed-in Steam accounts reported by the extension on Steam profile pages. The viewer is counted independently of the profile being visited. The backend checks that new Steam IDs exist, rate-limits new reports, and increments the total once per account in a Firestore transaction. The count starts when this version is used and excludes signed-out browsing. A private hashed Steam ID is used for deduplication and removed with Arc Stats account deletion. The counter measures reported usage and does not verify account ownership. The website can read the aggregate without access to individual usage records.

The website's extension API gateway is `app/api/extension/[...path]/route.ts`. It accepts a fixed list of extension operations at `https://www.arcstatistics.xyz/api/extension/{operation}` and forwards them to the Firebase Functions API. It also forwards Firebase Auth token exchange through server-side configuration. The gateway signs its Firebase requests and passes Vercel's verified client IP for existing per-IP limits. Keep `ARC_FIREBASE_ORIGIN`, `ARC_FIREBASE_API_KEY`, `ARC_EXTENSION_IDS`, and `ARC_EXTENSION_PROXY_SECRET` in the Vercel Production environment; store the matching proxy secret in Firebase Secret Manager. The Steam Web API, FACEIT, Leetify, and Firebase Admin credentials remain only in Firebase Secret Manager/runtime. The Vercel route does not expose a general Firestore or arbitrary URL proxy. Use `ARC_API_ORIGIN=https://www.arcstatistics.xyz` when rebuilding Chrome. The Steam OpenID callback continues to use Firebase Hosting. [Vercel environment variables](https://vercel.com/docs/environment-variables)
- The ARC badge appears after an account verifies through Arc Stats. It displays the ARC wordmark until you add the final PNG at `src/assets/arc-badge.png` and rebuild. Premium is an administrator-managed entitlement. Run `node scripts/premium.mjs PROJECT_ID STEAM_ID64 grant` or `revoke` using an administrator terminal with Firestore access. Premium members have a gold badge.

### Moderation

An eligible moderator first opens their Arc Stats personal overview to establish a verified account. From an administrator terminal with Google Application Default Credentials and Firebase Auth administrative access, run:

```powershell
gcloud auth application-default login
node scripts/moderator.mjs PROJECT_ID STEAM_ID64 grant
```

Use `revoke` to remove access. The command revokes existing sessions after changing the role. The moderator verifies again through **My reputation**, then uses **Moderate reports** to dismiss a report or remove its reported feedback.

## Data sources and verified coverage

| Provider | Integration | Production requirement |
| --- | --- | --- |
| Steam Community | Profile placement, theme colors, SteamID64 resolution and viewer detection | Active Steam session for voting |
| Steam Web API | Public app 730 playtime and recorded counters, plus verified voter names and avatars | Steam Web API key |
| Leetify Public CS API | Ratings, ranks, sample K/D and ADR, match results, and profile links | Leetify key and a public profile supported by the API |
| FACEIT Data API | Linked CS2 account, level, Elo, lifetime stats, recent results, and progress | FACEIT server-side key |
| CSFloat and Steam Community | CSFloat listing-based USD inventory estimate and Steam public CS2 inventory counts | Public Steam inventory and availability of both public endpoints |
| Firebase | OpenID flow state, custom Auth, Cloud Functions, Firestore reputation and moderation | Deployed Firebase project and the configured Chrome extension ID |

The live browser check verifies the showcase above Steam’s own content, width and computed header gradient, plus the signed-out public reputation view. The isolated browser scenarios cover the modal in both themes, tab navigation, account switching, sign-out, editing and removing feedback, reporting, and pagination’s backend separately. Production OpenID confirmation and live statistical responses require the deployed settings and provider credentials. Steam app 730 counters may include CS:GO activity, and the extension only displays provider fields that are available for the viewed player. [Leetify privacy policy for public API data](https://leetify.com/blog/privacy-updates-to-our-api-and-profiles/)

## Project files

| Location | Purpose |
| --- | --- |
| `src/content.js`, `src/steam.js`, `src/showcase.css` | Steam identity detection, mounting and theme inheritance |
| `src/stats.js`, `src/reputation-ui.js`, `src/dom.js`, `src/assets/` | Tab rendering, reputation controls, private modal and provider assets |
| `src/profile-toolbar.js`, `src/profile-settings.js`, `src/inventory-ui.js` | Name-row controls, profile preferences, bookmarks, and inventory popover |
| `src/background.js`, `scripts/build.mjs`, `.env.example` | Chrome worker, token storage, API transport and Manifest V3 build |
| `functions/index.js`, `functions/openid.js`, `functions/platform.js` | Functions routes, Steam verification and Firebase helpers |
| `functions/reputation.js`, `functions/shared.js`, `functions/providers.js` | Transactions, private access, vote reasons and data adapters |
| `functions/profile-tools.js`, `functions/inventory.js`, `functions/elo-history.js` | Account-scoped preferences and bookmarks, inventory values, and daily Elo observations |
| `firebase.json`, `firestore.rules`, `firestore.indexes.json`, `hosting/` | Deployment, database permissions, indexes and callback hosting |
| `tests/`, `scripts/moderator.mjs` | Unit, emulator and browser tests and moderator administration |
