# Dawdle

A map that shows the slowest pace that still gets you there on time. Pick a destination, an arrival time and how you're travelling. Barriers for a slow, normal and fast pace close in along your route. While you're in front of a barrier, that pace still gets you there.

It's a plain web page with no build step. Open it from an `https` address, because browsers only share your location with secure pages.

- `index.html`: layout and styles
- `dawdle.js`: the barrier sums, map, search and routing
- `demo-route.js`, `demo-map-*.png`: the demo walk

Settings and your current trip are saved only in your own browser. Your location goes to the services that draw the map and find routes: OpenStreetMap, Photon, Nominatim, Valhalla (FOSSGIS) and OSRM.

Icons are from [Lucide](https://lucide.dev) (ISC License). Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
