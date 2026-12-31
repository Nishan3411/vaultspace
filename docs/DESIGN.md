# Design

Two interfaces share one identity: the public site in `site/` and the application in `web/`. This page records what they are for and the decisions behind them.

## Who it is for

- **Keeper of private papers.** Has contracts, tax files and pictures, and does not want the storage provider to be able to read them.
- **Two people who share.** Want to give each other one folder, know who can open it, and be able to end that.
- **Reviewer.** Wants to see what the server gets, and where the protection stops.
- **Visitor of the site.** Should understand in a minute why the server cannot read the files, and try it.

## The idea

*A vault door, and you hold the key.* The logo is its wheel: a ring, two spokes that form a V, and a hub of brass.

Two colours have one meaning each and are never decoration:

- **Brass** is for keys and secrets, the things only you hold.
- **Green** is for what this browser has checked itself.

Everything else is ivory, graphite and steel. Whatever the server holds appears as it is: encrypted text on dark metal.

## Tokens

Defined in `web/src/styles/tokens.css`. The site imports that file.

| Role | Light | Dark |
|---|---|---|
| Page, surface, raised | `#F5F3EF` `#FDFCFA` `#FFFFFF` | `#101211` `#181B19` `#212523` |
| Text, second text | `#171A18` `#555A56` | `#F0EEE9` `#A9AEAB` |
| Main action | `#242725` | `#F0EEE9` |
| Key, as a fill and as text | `#BA9865` `#77582A` | `#BA9865` `#D3B27E` |
| Checked, as a fill and as text | `#456C60` `#35594E` | `#6D9D8C` `#8FBFAE` |
| Steel of the door | `#1C1F1D` `#242725` `#343937` `#A9AEAB` | the same |

- **Type:** Bodoni Moda for headings, Manrope for the interface, IBM Plex Mono for keys, hashes and encrypted text. Figures have equal width.
- **Shape:** rules and rows instead of cards, corners of 4 px, 44 px targets on touch screens.
- **Motion:** 140 ms for controls, 240 ms for the interface, 320 ms for panels, 1.1 s for the door after unlocking. Reduced motion skips the door and shows stills.

## Site

| Page | Content |
|---|---|
| `/` | The vault door, a bench to lock something yourself, one folder seen by you and by the server, six things that can go wrong |
| `/security` | Which key opens which, what the server learns, what is noticed, what cannot be stopped, what locking costs |
| `/docs` | Installation, sample vault, backup |

![The site](images/site.webp)

**The door works.** The wheel turns a pinion of 12 teeth, four planets of 24 carry the motion to a ring of 60, and spiral slots in that ring draw back twelve bolts. All of it is computed from one angle, so the teeth stay in mesh. Each step stands for one step of the real thing: the password turns the wheel, one key moves the next, every piece is bolted by itself. Behind the door hang files as the server has them, and they open one block at a time.

**The bench uses the code of the application.** "Lock something" calls `web/src/lib/crypto` in the page. Text or a file is locked with a real password, one bit can be changed, and the refusal that follows is the real one. The site check fails if any request carries what was typed.

**The comparison is recorded.** `site/scripts/record.mjs` uploads eight files to a disposable server and reads back what its database and disk hold.

**The site says where it ends.** One of the six cases is a server that changes the application. The answer there is "exposed", three times.

The scene is drawn by code; there are no model files. It loads after the text, pauses when hidden, and lowers its resolution if frames take too long. Without WebGL a still image takes its place.

## Application

| Group | Pages |
|---|---|
| Vault | Overview, Files, Recent, Upload |
| Sharing | Shared with me, Links, Access |
| Upkeep | Versions, Storage, Trash, Activity |
| Account | Security, Recovery, Devices, Settings |

`Cmd K` searches names and pages. `?` lists the shortcuts. Every folder, filter, file and comparison has its own URL.

**The overview is a wall of small doors,** one for each file. It answers what is in the vault, what is shared, and what still needs care.

![Overview](images/home.png)

**One switch shows what the server sees.** `Shift C` in Files replaces every name with its encrypted form and every size with the stored size. It is the claim of the product as a control.

![Files as the server sees them](images/files-server.png)

**The details answer "who can open this?"** They also count people who get in through a folder further up, and name that folder. Below stands what the server holds for this item.

**A transfer says what it is doing:** encrypting, uploading, signing, "Encrypted and stored", or failed with a reason, with one cell for each chunk. "Encrypted and stored" appears only after the server has accepted the signed manifest.

**A preview shows nothing before the last check has passed.** Pictures, PDF, text, tables, sound and video open in the page. If a chunk was altered, there is an error and no half picture.

![A PDF](images/viewer.png)

**Search never asks the server.** The browser fetches the list of the whole drive once, decrypts it and searches there. Filters can be saved; they are stored encrypted.

**Undo before warnings.** Moving, renaming and deleting can be undone. A question appears only where something cannot be taken back.

## Narrow screens

Below 1000 px the navigation moves into a drawer. On a phone the table becomes a list with two lines for each file, the details open as a sheet from below, and selections have a bar at the bottom edge. On the site the text moves below the door.

| Dark | Phone |
|---|---|
| ![Files in the dark theme](images/files-dark.png) | <img src="images/files-phone.png" alt="Files on a phone" width="230"> |

## The door

Signing in happens at the closed door, beside a table of what the server receives. After unlocking it swings open once.

![Sign in](images/door.png)

## Checks

`npm run check` in `web/` starts a disposable server, fills it with three people and their files, opens 33 views at 11 sizes, applies the WCAG 2.2 AA rules of axe in both themes and on a phone, and carries out 21 tasks. `npm run check` in `site/` does the same for its three pages. Neither replaces a test with a screen reader, which has not been done. Only Chromium was used.
