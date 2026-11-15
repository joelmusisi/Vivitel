# Trip Threshold Configuration Changes

## Summary
Updated device binding defaults to align trip completion thresholds with the core trip rules engine. All new device bindings now use **30 seconds** for both trip completion and standing delay detection.

## Changes Made

### Frontend: Device Bindings (Bindings.tsx)
**File:** `frontend/src/pages/manage/Bindings.tsx`

Changed default advanced settings in the device binding creation flow:
- **armingDelay:** 5 minutes → **30 seconds** (0h 0m 30s)
- **standingDelay:** 2 minutes → **30 seconds** (0h 0m 30s)

```typescript
// Before
armingDelay: { hours: 0, minutes: 5, seconds: 0 },
standingDelay: { hours: 0, minutes: 2, seconds: 0 },

// After
armingDelay: { hours: 0, minutes: 0, seconds: 30 },
standingDelay: { hours: 0, minutes: 0, seconds: 30 },
```

### Backend: Trip Rules Engine (Already Aligned)
**File:** `backend/src/shared/traccarTrips.ts`

No changes needed—the core trip engine already uses 30-second thresholds:
- **ignitionOffMs:** 30,000 ms (trip completion)
- **stationaryMs:** 30,000 ms (leg splitting)

## Behavior

### Trip Completion
- **Before:** Ignition had to stay off for 5 minutes to close a trip
- **After:** Trip closes when ignition stays off for **30 seconds**

### Sub-trip Detection (Leg Splitting)
- **Before:** Vehicle detected as stationary for 2 minutes while ignition on ended a driving leg
- **After:** Stationary period of **30 seconds** ends a driving leg

### Driver Management
- Driver details reset after trip completion
- New trips begin with no pre-assigned driver ("No Driver")
- Fresh driver identification required for each trip

### Existing Bindings
- Preserved: All existing device bindings retain their saved configuration
- Only new bindings use the updated 30-second defaults
- Clients can still override per-binding thresholds in the Advanced page

## Testing
✅ `tripRulesFromBinding.test.ts` — 3 tests passed  
✅ `traccarTrips.test.ts` — 8 tests passed  
✅ Frontend typecheck — No errors  
✅ Build — Successful (frontend + backend)  
✅ Deploy — Successful to Cloudflare Pages  

## Timeline Integration
The Trip Timeline page automatically respects these thresholds:
- Trips are reconstructed from position history using the device binding's configured delays
- Trip segments (moving/idle) are computed based on the standing delay
- Timeline visualization updates as position history arrives

## Deployment
- **Commit:** `0b7efa6` - "Align trip thresholds: change default delays to 30 seconds for both arming and standing"
- **Frontend Deploy:** https://6a7bff62.vivi-telematics-frontend.pages.dev
- **Status:** ✅ Live
