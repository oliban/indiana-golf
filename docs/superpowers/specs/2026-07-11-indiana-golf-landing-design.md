# Indiana Golf — Landing Page, Persistent Login, Photo Import

Date: 2026-07-11
Status: Approved (revised: iCloud shared-album fetching dropped by user decision)

## Concept

Rebrand the app as **Indiana Golf**: your golf journey presented as a filmic
experience. A landing page becomes the hub — it explains the concept, connects
your Golf-ID, imports your photos, and launches the journey (the existing
Leaflet map flight).

## Research conclusion (Apple sync)

- There is **no public API** for third-party web access to a user's iCloud
  Photo Library, and Sign in with Apple grants only name/email — no photos
  scope. True "connect Apple ID → auto-sync" is impossible for a web app.
- The iCloud shared-album workaround (public link + unofficial JSON feed) was
  prototyped and then **rejected by the user**: it only reaches photos the
  user manually places in a public album.
- Chosen instead: **bulk photo upload with EXIF matching**. The user gathers
  golf photos in a folder on their phone/computer and drops them into the
  app; EXIF date + GPS attach each photo to the right round automatically.

## Decisions

1. **Photo import** = bulk file picker / drag-drop on the landing page.
   EXIF is read client-side (vendored `exifr`, MIT): `DateTimeOriginal` +
   GPS coordinates.
2. **Matching**: a photo attaches to a round with the **same calendar date**.
   If several rounds share the date, GPS distance to the course coordinates
   disambiguates; without GPS, nearest tee time wins. Photos with no
   same-date round are skipped and counted in the import report.
3. **Persistent login** = Golf-ID + password in `localStorage`; silent
   auto-login on page load. Backend stays stateless — no server changes.
4. **Photo storage** = browser IndexedDB. Photos are downscaled to ≤1600 px
   JPEG before storing. HEIC is converted with vendored `heic2any` (lazy-
   loaded 1.3 MB wasm decoder, fetched only when a HEIC file appears), since
   most browsers can't decode HEIC natively; already-stored raw HEIC blobs
   are healed to JPEG on first display. `navigator.storage.persist()` is
   requested to protect against eviction. Originals never leave the device.
5. **Landing extras**: the photo card shows a running count of attached
   photos ("X foton fästa på Y ronder hittills"), and the hero shows a title
   image (`frontend/hero.jpg`, resized from the user's `Indiana Golf.png`,
   heavy sepia grade).
6. **Rounds cache**: fetched rounds are cached in `localStorage`
   (`indianagolf.data`) for instant boot; a cache older than 24 h re-fetches
   silently in the background, plus a manual "Uppdatera ronder" button with
   a data-age line. Fresh data arriving while the map is open is held until
   the user returns to the landing (no mid-journey teardown).
7. **Journey card presentation**: user photos are the hero — a large
   filmstrip (12 rem prints, alternating slight rotation, lightbox on tap)
   directly under the aerial still; card widened to min(34rem, 56vw) with
   internal scroll. Deleting a photo takes two clicks (✕ arms to "Ta bort?",
   auto-reverts after 3 s).

## Components

### 1. Landing page (`#landing-view`, replaces `#login-view` as boot screen)

- "Indiana Golf" hero + short filmic pitch, existing sepia/expedition style.
- **Connect Golf-ID card**: existing Golf-ID/password form inline. On success:
  store credentials, flip to connected state, and render the **last 5 rounds
  as a generated sentence or two** (course span, best round, HCP movement).
- **Photo import card**: drop zone + file picker (`multiple`,
  `accept="image/*"`). Requires golf data (matching needs rounds); disabled
  with a hint until Golf-ID is connected. After import: report
  "X av Y foton matchade N ronder" + skipped count.
- **"Begin the journey"** button → map view. A back-link in the map panel
  returns to the landing hub.
- On refresh: auto-login from stored credentials; landing appears already
  connected with the last-5 summary. 401 → clear credentials, show form with
  a note; other errors keep credentials and show a retry message.

### 2. Journey card photos

- Each journey card gets a photo strip (imported + manually added together)
  loaded from IndexedDB by the round keys of the stop, and an
  **"＋ Lägg till bilder"** button that attaches picked files directly to the
  shown round (no EXIF needed). Tap a photo → full-screen lightbox.
- Round identity key: `clubName + "|" + (round.time || round.date)`.

## Error handling

- Auto-login failure → see above.
- Files without EXIF date: fall back to file `lastModified`; if that finds no
  same-date round either, count as unmatched.
- Unreadable/undecodable files: skipped, counted in the report.

## Testing

- Existing pytest suite must stay green (no backend changes).
- Manual drive-through: landing flow, refresh persistence, bulk import with
  golf photos, per-round manual add, lightbox.

## Out of scope

Sign in with Apple, iCloud fetching of any kind, server-side persistence,
accounts, multi-user, photo deletion UI (can come later).
