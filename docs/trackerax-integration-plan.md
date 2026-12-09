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

## Built now (branch `trackerax-server`, not deployed, everything switched off)

Two switches: `TRACKERAX_ENABLED` (read, positions, live video) and `DEVICE_ROUTING_ENABLED` (save, commission, notifications).

- **Show-only list** at `/api/device-platforms`: each asset's category, its connection today and the one its device type belongs to.
- **New devices by type.** A new Streamax device is created on its platform in its site's group. A new 808 or VIVI Vision device is registered on 808. A device already on Traccar stays there. A failure is reported and never falls back to Traccar.
- **Positions** of linked Streamax devices, every two minutes.
- **Live video**, relayed by Vivi through a signed address for one device and one channel. The account key and the platform's name never reach the browser.
- **Notification bindings.** Compiling a configuration group applies its binding to each Streamax device: one alert per device and event. An event removed from the binding is switched off. An event the platform has no equal for is returned as "not applied".
- **Immobilizer** requests for Streamax devices are refused, because nothing would reach the vehicle.

Added on branch `security-group-site-access`, not yet tried with the live account or a real camera:

- **History.** Trips, routes, stops and events of linked Streamax devices, answered through the same interface the pages already use. Only for assets of the caller's database and sites. The platform's clock and units are converted.
- **Settings follow Vivi.** Every two minutes, changed notifications, location alerts and locations are applied, including speed and idle limits. Vivi adds and changes its own alerts and geofences there and never deletes any.
- **Alerts to people** (email, in app, SMS) go out from Vivi for events the platform raised.
- **Camera videos.** Event clips, files the camera uploads itself and requested recordings are kept in `camera_clips` and, when B2 is set up, copied there. Camera events are filmed by default; this uses the vehicles' SIM data.

Not built: all of this on `uk` (it saves assets through GPS IoT), and GPS IoT on `za`.

## Separation

- TrackeraX holds all customers in one account, so Vivi alone decides who sees what. A user needs the asset's database, and its site when limited to some sites.
- Each site has its own device group, and each alert covers one device.
- A position is accepted only for the linked device with the same identifier.

## Storage

Nothing new is written to Cloudflare D1 or KV. The site group ID, asset links and positions go to the VPS, like other operational data. Live video stores nothing. The tests run with D1 and KV unavailable.

## Our own server name in the devices

Use a Vivi name, for example `cam.vivitelematics.ca`, in the device instead of `gps.trackerax.com`. The port stays the same.

- `gps.trackerax.com` points straight to one address (66.94.113.203), and its Streamax ports 6402 and 7402 answer from outside.
- Create a CNAME from the Vivi name to `gps.trackerax.com`, set to **DNS only** in Cloudflare (grey cloud). The orange cloud passes web traffic only and would cut the devices off.
- Change one test device first, both the main and the backup server, and confirm it connects before changing others.
- The name in the device is then ours, so a later move to another server is one DNS change with no visit to the vehicle.
- It hides the name, not the address. Someone who looks the name up can still see where it points. The platform also tells a camera where to send live video, so video may go to its address directly.
- Full ownership needs our own server for the device's protocol. Vivi's VPS already understands JT/T 808 positions. It has no JT/T 1078 video server and no Streamax N9M support.
- Check which protocol the device uses. The settings page with Register, Authentic and Logout looks like JT/T 808 (factory port 6015), while N9M uses 6402 and 7402.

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

1. Release the show-only list and run it on each database.
2. Bring one Streamax unit online. Test commissioning, position, live video and a compiled notification with a real account key.
3. With the same unit, test trips, an alert email, an event clip and a requested video.
4. Build Streamax and 808 on `uk`, and GPS IoT on `za`.
5. Existing devices, only if you choose, one site at a time.

## Decisions needed

| Question | Why it matters |
|---|---|
| Which Streamax and 808 model names do you use? | Only AD Plus has been confirmed by you. A model without the word Streamax, and not on the list, would go to Traccar. |
| New devices only, or existing ones too? | Moving existing devices means reprogramming them. |

## Safety rules kept

- No change to existing forwarding addresses, secrets or formats.
- Only a fixed list of TrackeraX addresses can be called. TrackeraX deletes things with ordinary GET calls, so a fixed list is needed.
- One vehicle stays one asset. A second asset with the same IMEI makes some forwarding endpoints refuse its data.
- The Telemetry API is not used. It sends positions into TrackeraX, which would copy your fleet there.

## Not confirmed

- No call has been made with a real account key, and no Streamax unit has been tested.
- TrackeraX's manual lists Streamax MDVR (N9M) on port 6402 and video on port 7402, but its API docs do not name Streamax among the video types.
- The account expires 10 December 2026. TrackeraX's permission to integrate and its request limits are still needed.
- The account currently allows 25 devices.
