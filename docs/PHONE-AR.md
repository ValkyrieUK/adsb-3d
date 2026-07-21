# Phone AR

Phone AR is a browser-only camera overlay for standing outside with a
phone and looking for traffic in the sky. It is separate from Floor AR,
the WebXR mode that places the full 3D scene on a real floor like
Google's AR animals. Phone AR uses the rear camera, geolocation, and
phone orientation sensors instead of `navigator.xr`.

## Requirements

- HTTPS or localhost. Camera, GPS, and motion sensors do not work on
  plain LAN HTTP in normal mobile browsers.
- A mobile browser with rear-camera access, geolocation, and device
  orientation events.
- A local/nearby feed. The overlay uses the phone's own GPS position, so
  remote feeds can be misleading if the phone is nowhere near the
  receiver airspace.

## How It Works

The app starts the rear camera and places aircraft tags over the video.
Each tag is projected from the phone's location to the aircraft's live
latitude, longitude, and altitude:

- bearing controls left/right placement
- elevation controls up/down placement
- altitude color matches the normal ADS-B 3D palette
- tapping a tag selects that aircraft and opens the normal detail sheet

The map, range rings, and CSS2D labels are hidden while Phone AR is
active. A small top bar shows status and provides heading nudges:

- `-5` / `+5` adjust compass alignment
- `0` resets the heading offset
- `Exit` stops the camera, GPS watch, and sensor listener

## Limits

This mode is intentionally approximate. Browsers do not expose reliable
camera field-of-view metadata, phone compasses drift, and some Android
browsers only expose relative orientation instead of true compass
heading. Phone AR should be treated as an outdoor spotting aid, not a
precision sighting instrument.

If the overlay is obviously offset, use the heading nudge controls while
pointing at a known aircraft, runway direction, or landmark.
