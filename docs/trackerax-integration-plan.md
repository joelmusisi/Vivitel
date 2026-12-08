# Device platforms by model, servers by region

Written 8 December 2026. Replaces the first version of this plan, which proposed a separate `tx` server.

## The rule

1. **The device type chosen in Device Binding decides the platform.**
2. **The server reflects the user's region.** Streamax, VIVI Vision and 808 devices work the same on every server. Other trackers use GPS IoT on UK and ZA, and Traccar elsewhere.
3. **Users never see the name TrackeraX.** They see "Streamax Devices".

```
Asset → Configuration group → Device binding → Mobile device type → Category
```

| Category shown | Device types | `us` `ent` `ae` | `uk` `za` |
|---|---|---|---|
| **Streamax Devices** | Streamax, AD Plus | TrackeraX | TrackeraX |
| **VIVI Vision Devices** | VIVI Vision A1 and A1+ (not Streamax hardware) | CMS 808 | CMS 808 |
| **808 Devices** | CMS 808, JT808 (JT/T 808), MR700, VC-400, MDVR | CMS 808 | CMS 808 |
| **GPS IoT Devices** | Every other tracker | Not used | GPS IoT |
| **Tracking Devices** | Every other tracker | Traccar | Not used |
| None | No device type chosen | Not sent anywhere | Not sent anywhere |

VIVI Vision has its own category and uses 808. Streamax is checked first, so "Streamax MDVR" is a Streamax device. In Vivi's built-in list, JT808, VIVI Vision A1 and VIVI Vision A1+ change platform, from Traccar to 808. Device types added by hand are stored on the live server and were not checked.

**GPS IoT on ZA is only partly set up.** The live code creates a GPS IoT client for each ZA site, but the GPS IoT pages and data calls answer on `uk` only. ZA trackers cannot be moved to GPS IoT until that is built.

## Built now (branch `trackerax-server`, not deployed)

- The rule above, in `backend/src/shared/devicePlatform.ts`. Only the show-only list below uses it, so commissioning is unchanged.
- A show-only list at `/api/device-platforms`, for administrators. For each asset in a database it gives the device type, the platform by the rule, the platform used today, and whether they differ. It moves nothing.
- A read-only connection to TrackeraX under `/api/streamax/*`, switched off. When on, it is for administrators only.
- Tests that record how the existing forwarding endpoints in the main backend answer, so any later change to them shows up.
- A test that fails if the name TrackeraX appears in the website or in an answer sent to the browser.

## Hierarchy

| Vivi | TrackeraX | Notes |
|---|---|---|
| Dealer, Organisation, Database | No equivalent | Its accounts go administrator → manager → user. Its "companies" are contact details, not levels. |
| Site | One device group | Title shows the full path, for example `Dealer / Organisation / Database / Site`. Vivi stores the group's ID, so renaming a site cannot break the link. |
| Asset | Device in that group | Vivi stores the device's ID on the asset. |
| Users, roles, security groups | Not copied | Users sign in to Vivi only. Vivi checks their site before showing a device. |

Vivi stays the only place where the hierarchy is managed. TrackeraX groups have no parent levels, so they cannot hold it.

## How devices are chosen today

- **By server:** `us`, `ent` and `ae` use Traccar, `za` uses CMS 808, `uk` uses GPS IoT.
- **By a setting:** "Standalone mode" on an asset keeps it off Traccar.
- **Not by the device binding.** That is what changes.

## Next steps

Each one is a separate release and waits for your go-ahead.

1. **Done: starting version.** v2.56.25 is live and is the base of this branch. The unreleased Device Binding screens on `release-candidate` are not included and will need merging separately.
2. **Built, not released: show only.** Release it, run it on each database, and correct wrong matches before anything is routed.
3. **New Streamax devices.** Create them in TrackeraX when commissioned, and keep them off Traccar and 808.
4. **New 808 devices,** on every regional server.
5. **Pages.** Live tracking, history, events and video read from the asset's platform instead of the server's.
6. **Existing devices,** only if you choose, one site at a time. A device keeps reporting to the address programmed into it, so changing Vivi alone would make it disappear.

## Decisions needed

| Question | Why it matters |
|---|---|
| Which Streamax and 808 model names do you use? | Only AD Plus has been confirmed by you. A model without the word Streamax, and not on the list, would go to Traccar. |
| New devices only, or existing ones too? | Moving existing devices means reprogramming them. |

## Safety rules kept

- No change to existing forwarding addresses, secrets or formats.
- Only two TrackeraX addresses can be called. TrackeraX deletes things with ordinary GET calls, so a fixed list is needed.
- One vehicle stays one asset. A second asset with the same IMEI makes some forwarding endpoints refuse its data.
- The Telemetry API is not used. It sends positions into TrackeraX, which would copy your fleet there.

## Not confirmed

- No call has been made with a real account key, and no Streamax unit has been tested.
- TrackeraX's manual lists Streamax MDVR (N9M) on port 6402 and video on port 7402, but its API docs do not name Streamax among the video types.
- The account expires 10 December 2026. TrackeraX's permission to integrate and its request limits are still needed.
- The account currently allows 25 devices.
