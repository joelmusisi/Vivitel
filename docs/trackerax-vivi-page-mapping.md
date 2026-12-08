# TrackeraX → Vivi page mapping

Checked 8 December 2026. TrackeraX v5.1.0 (manager account) against the `vivi_telematic` source code (latest commit: Release v2.56.25).

## How to read this

| Status | Meaning |
|---|---|
| **Match** | A Vivi page does the same main job with real data behind it. Small differences are noted. |
| **Partial** | Vivi does part of the job. The gap is named. |
| **Shell** | Vivi has a page or button for it, but the code has no working data behind it. |
| **Missing** | No equivalent found in Vivi. |
| **Locked** | Turned off for this TrackeraX account, so the page itself could not be compared. |

How it was checked:

- TrackeraX pages were opened or loaded read-only. Nothing was saved, sent or deleted.
- Vivi was checked by reading its code, not by running it. "Match" means the code supports the job; it is not a live test.
- File paths are relative to `vivi_telematic/frontend/src/` unless stated.

## 1. Main app (map side)

| # | TrackeraX page | What it does there | Vivi page | Status | Evidence and differences |
|---|---|---|---|---|---|
| 1 | Objects / Dispositivos | Live list and map, status counts, filters | Track › Live Tracking `/Track/tracking/live` | **Match** | `pages/LiveTracking.tsx`. The admin-style list is Fleet Admin › Assets. |
| 2 | Add / edit device | Device, SIM dates, icons, fuel, sensors, accuracy, cameras | Track › Assets `/Track/fleet/assets`, with Control › Libraries, Bindings and Configuration Groups | **Partial** | Device, camera and sensor setup exist, spread over several pages. No SIM activation or expiry dates found. |
| 3 | Cameras / Cámaras | Multi-camera page | Track › Live video streaming `/Track/videos/live-video-streaming` | **Locked** | Nearest Vivi page only, matched by name. |
| 4 | Device menu: Live, Multi-camera, Recordings | Live view and playback for one device | Track › Live video streaming and Video gallery | **Partial** | Menu entries seen; the players were not opened because both devices were offline. Vivi also has intercom. |
| 5 | Device menu: Gallery, Take photo | Stored media and photo on demand | Track › Video gallery `/Track/videos/video-gallery` | **Partial** | The gallery handles photos and video. No working photo-on-demand button was confirmed. |
| 6 | Events / Eventos | Event log: time, device, type, message, geofence, speed; CSV, Excel and PDF | Track › Info Hub › Streams `/Track/info-hub/streams` | **Match** | `pages/monitor/infoHub/Streams.tsx`. For exports use Analyze › Reports › Notification Reports. Notification Analyser is only a 24-hour summary. |
| 7 | History / Historial | Route on map, stops, replay, graph, data log; GSR, KML, GPX and CSV export | Track › Historical Tracking `/Track/tracking/historical`, plus Trip Timeline for graphs | **Partial** | Replay works on real data. No KML or GPX export. Historical Tracking downloads JSON. **Trip Timeline's "Download GPS data" writes one fixed sample row** (`pages/TripTimeline.tsx:2554`). |
| 8 | Ecodrive | 0–100 driving score, trip scores, fleet ranking | Analyze › Dashboards › Driver Scorecard, and Reports › Scoring / RAG | **Partial** | Same purpose. The scoring formulas were not compared, so do not expect equal scores. Control › User Scoring only stores text rows. |
| 9 | Alerts: device and driver types | Speed, idle, ignition, SOS, fuel, AI camera alerts | Control › Device Alerts `/Control/notifications/device-Alerts` | **Match** | AI fatigue, phone, smoking, seatbelt, lane and collision events are in `data/notificationLibrary.ts`. Vivi sends email, in-app/push and SMS (if configured). No outgoing webhook found. |
| 10 | Alerts: geofence types | Enter, exit, stop or idle at a place | Control › Location Alerts `/Control/notifications/satellite-assisted-notifications` | **Match** | Ten event types in `utils/locationAlertEvents.ts`, including entry, exit, duration and speeding in a location. |
| 11 | Alerts: route deviation | Corridor width and off-route warning | Track › Routes › Tracking (status alerts) | **Shell** | The alert choices save, but only the settings panel uses them. No code detects a deviation. |
| 12 | Send command | Any command, templates | Live Tracking › Immobilizer, and Track › Device Remote Actions | **Partial** | Immobilizer and camera actions exist. No general command or template screen found. |
| 13 | Send command: Schedule, Logs | Timed commands and a history of sent ones | None | **Missing** | No matching screen found. |
| 14 | Share / Compartir | Link for devices, geofences, POIs or routes; chosen expiry; list of links | Live Tracking › Share live location | **Partial** | One asset per link, fixed at 12 hours, by email. |
| 15 | Reports / Reportes | 87 report types; HTML, JSON, XLS, XLSX, PDF, CSV | Analyze › Reports `/Analyze/insights/reports` | **Partial** | See section 3. |
| 16 | Reports: scheduled by email | Daily, weekly, monthly | Analyze › Subscriptions (opens the tab in Reports) | **Shell** | Saved per user and labelled "Queued for email", but no code that sends them was found in the backend or its scheduled job. |
| 17 | Chat | Messages to the driver's tracker app | Instant messaging `/Track/jobs/instant-messaging` | **Shell** | Hard-coded empty, and not in the menu. Command Center chat is customer support, **not** the same thing. |
| 18 | Tasks: new, all | Pickup and delivery jobs, time windows, status, invoice | Track › Tasks `/Track/tasks/tasks` | **Shell** | `pages/monitor/Tasks.tsx`: the list is hard-coded empty and nothing loads or saves. |
| 19 | Tasks: task sets | Groups of tasks | None | **Missing** | Track › Templates is for message templates, and is also an empty shell. |
| 20 | Geofences / Geocercas | Zones, import, export | Track › Control Locations `/Track/tracking/Control-locations` | **Match** | Circle, rectangle, polygon and line; CSV import and export. |
| 21 | Area / Área | Measure an area on the map | Live Tracking › Map tools | **Partial** | The area tool opens the polygon drawing tool for a location. No area result was confirmed. Distance measuring exists. |
| 22 | Routes: list, groups, import, export | Planned lines on the map | Track › Routes › Libraries `/Track/routes/libraries` | **Partial** | Vivi routes are built from stops. No route groups or import found. |
| 23 | Routes: assignments | Route to device, validity dates, schedule | Track › Routes › Workflow, then Resource allocation | **Match** | Vivi splits this over two pages and also assigns the driver. |
| 24 | Routes: runs | Actual start, end, distance, deviation | Track › Routes › Tracking `/Track/routes/Tracking` | **Partial** | Shows allocated plans. **Health always says "stable"** (`pages/monitor/journey/Monitoring.tsx`). It does not record runs. |
| 25 | POI / Punto de Interés | Marker points, groups, import, export | Track › Control Locations | **Partial** | Vivi has no separate POI; a location has to do both jobs. |
| 26 | Expenses / Gastos | Costs for all devices in one list | Track › Assets › Other cost data and Fuel data tabs | **Partial** | Entered per asset. No fleet-wide expense list. |
| 27 | Services / Maintenance | Due by km, engine hours or days; warnings | Track › Assets › Service history and Reminders tabs | **Partial** | Reminders hold a due date only, with no automatic warning found. Home's "Maintenance Due" reads service-due fields that no form in the code fills in. |
| 28 | Tools: Drivers (also in Setup) | Name, RFID, phone, devices | Track › Drivers `/Track/fleet/drivers` | **Match** | Vivi holds more: licence, expiry, employee number. |
| 29 | Tools: Activate GPS device | Sends APN setup by manufacturer | Track › Assets › Commission asset | **Partial** | Commissioning exists, but no APN setup by SMS was confirmed. Mobile Device Admin's Add, Import and Firmware buttons do nothing. |
| 30 | Nearest units | Closest vehicles to an address | None | **Missing** | No such search found. |
| 31 | Setup: units, time zone, formats | Personal preferences | Control › Personal Settings `/Control/user-settings/personal-settings` | **Match** | Units, time zone, format and language. |
| 32 | Setup: device groups | Group devices | Sites, and Assets › Custom groups | **Match** | Vivi's structure is dealer › organisation › database › site. |
| 33 | Setup: custom events | Own event rules by protocol | Control › Libraries and Bindings | **Match** | Vivi's version is larger and works differently. |
| 34 | Setup: SMS/API gateway, GPRS templates | User's own gateway and templates | None | **Missing** | SMS in Vivi is one server-level provider. |
| 35 | Overview / Descripción general | Device status, alerts, tasks, distance | Home `/` | **Match** | `pages/Home.tsx`. Vivi's Home has no tasks panel. |
| 36 | Help / Manual | In-app manual and questions | None in the signed-in app | **Missing** | Command Center offers support contact, not a manual. |
| 37 | Assistant | AI assistant | Ada Assistant (top bar) | **Locked** | For Vivi's side: Ada lists data problems; other questions get a fixed sample reply. |
| 38 | Bots | Telegram and WhatsApp | None | **Locked** | No Vivi equivalent found. |

## 2. Admin side

| # | TrackeraX page | What it does there | Vivi page | Status | Evidence and differences |
|---|---|---|---|---|---|
| 39 | Dashboard | Expiring accounts and SIMs, offline devices, failures | Control › Device Health Status `/Control/config/Vivi-d-Track-configuration` | **Partial** | Covers offline and never-connected devices. No expiring accounts or SIMs. |
| 40 | Users / Usuarios | Accounts, limits, expiry, permissions | Control › Users, Roles and Security Groups | **Partial** | Permissions are covered. No device limit or expiry date per user, apart from demo trials. |
| 41 | Devices / Dispositivos | All devices, connection state, owner | Control › Device Health Status, and Track › Assets | **Match** | Same online, silent and never-connected idea. |
| 42 | Metrics / Métricas | Fleet connection and movement counters | Control › Device Health Status, and Home | **Partial** | Connection counts match. The full set of 21 counters is not on one page. |
| 43 | Server settings | Default language, units, map centre, support contact | None for the whole platform | **Missing** | Personal Settings is per user. Organisation settings only stores text rows and is not in the menu. |
| 44 | Appearance / Apariencia | Own logo, colours, login page | None | **Missing** | The logo is fixed in `utils/brandLogo.ts`. |
| 45 | Broadcast messages | Message many users, with sent and failed counts | None | **Missing** | Vivi's maintenance notice is only a software-update banner. |
| 46 | Content: email, API gateway and push templates | Edit system messages | None | **Missing** | Device Alerts lets you word an alert, but there is no system template page. |
| 47 | Content: popups | Pop-up announcements | None | **Missing** | |
| 48 | Content: companies | Company name, registration, VAT | Control › Organisations `/Control/operations/organisation-groups` | **Partial** | No registration or VAT number. Track › Customers is an empty shell, so do not map to it. |
| 49 | Content: public cards | Public profile page with links | None | **Missing** | |
| 50 | Scheduled report log | What was sent, to whom | Reports › Subscriptions tab | **Shell** | Lists schedules, not deliveries. See row 16. |
| 51 | Stored media | Storage used, retention, next deletion | None | **Missing** | Video gallery shows media, not storage. |
| 52 | Quick actions | Shortcuts to admin pages | None needed | **Missing** | Links only; no function of its own. |
| 53 | API documentation | Public API reference | None | **Missing** | Control › Personal Access Tokens only stores labels. The backend has a `/pat` route that creates tokens, but the page does not call it. |
| 54 | Version | Release notes | None | **Missing** | |

## 3. Reports by group

TrackeraX has 87 types in 11 groups. These are matched by purpose and name. Columns and calculations were **not** compared, because the account has almost no data.

| TrackeraX group | Types | Closest Vivi category | Main gaps |
|---|---|---|---|
| General information | 9 | Trip, Movement | Shift-based summary |
| Trips, drives and stops | 10 | Trip (Detailed, Daily, Logbook) | Stops-only report |
| Geofences and POIs | 16 | Movement (Location Overview, Location to Location), Routes Dwell Time | Shift, ignition and POI versions |
| Speed | 7 | Notification reports, Road Speed Limit Dashboard | Below-minimum and ECM speed |
| EcoDrive and behaviour | 5 | Scoring, RAG | Formulas not compared |
| Fuel and sensors | 12 | Fuel (Refills, Drop, Measured, Comparative) | Temperature, flow meter, load/unload |
| Engine and odometer | 7 | Fuel (Engine Hours), Mileage | Engine-hours graph |
| Routes | 3 | Routes (Summary, Exceptions, Dwell) | Planned against actual |
| Drivers | 3 | Scoring, Driver List | Maximum RPM, driver history |
| Device status | 7 | List (Current Mobile Status, Asset Configuration) | Connection and disconnection time |
| Administration and operations | 8 | Notification, Cost | Sent commands, raw positions, vehicle access by user |

## 4. Names that look alike but are not the same

- **Chat** is not Command Center. One is for drivers, the other is customer support.
- **Task sets** are not Track › Templates, which is for messages.
- **Services** means vehicle maintenance, not a software service.
- **API Gateway** means outgoing SMS/API messages, not API access.
- **Companies** maps to Organisations, not Customers.
- **Vivi-d-Track-configuration** is the old address of Device Health Status.

## 5. Not confirmed

- Cameras, Assistant and Bots are locked on this TrackeraX account.
- Live video, recordings and photo capture were not played or triggered.
- Report outputs and Ecodrive scores were not compared number by number.
- Higher TrackeraX admin levels may have pages a manager account cannot see.
- Vivi was not run, and the deployed version may differ from this source folder.
